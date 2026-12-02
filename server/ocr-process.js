import { createWorker } from 'tesseract.js';
import { extractIdFields, mergeIdFields } from '../shared/id-document.js';

// Each pass reads different documents well: the mixed pass handles Arabic cards, sparse mode finds
// scattered card fields, and English with adaptive thresholding reads Latin cards on busy backgrounds.
const PASSES = [
  { langs: 'eng+ara', params: { tessedit_pageseg_mode: '6', thresholding_method: '0' } },
  { langs: 'eng+ara', params: { tessedit_pageseg_mode: '11', thresholding_method: '0' } },
  { langs: 'eng', params: { tessedit_pageseg_mode: '3', thresholding_method: '2' } },
];
// Phone photos of cards are often sideways.
const ROTATIONS = [0, 270, 90, 180];

process.once('message', async ({ data, langPath }) => {
  const workers = new Map();
  try {
    const image = Buffer.from(data, 'base64');
    let best;
    for (const degrees of ROTATIONS) {
      const texts = [];
      let confidence = 0;
      for (const pass of PASSES) {
        if (!workers.has(pass.langs)) workers.set(pass.langs, await createWorker(pass.langs, 1, { langPath, cacheMethod: 'none', errorHandler: () => {} }));
        const worker = workers.get(pass.langs);
        await worker.setParameters(pass.params);
        const result = (await worker.recognize(image, { rotateRadians: degrees * Math.PI / 180 })).data;
        texts.push(result.text);
        confidence = Math.max(confidence, result.confidence);
      }
      const fields = mergeIdFields(texts.map(extractIdFields));
      const score = Object.keys(fields).length + (fields.name ? 2 : 0);
      if (!best || score > best.score) best = { score, fields, text: texts.join('\n\n') };
      // Stop turning the image once it reads well: a name plus another detail, or a confidently read upright page.
      if ((fields.name && Object.keys(fields).length >= 2) || (fields.name && confidence >= 65)) break;
    }
    process.send({ text: best.text.slice(0, 20000), fields: best.fields });
  } catch {
    process.send({ error: true });
  } finally {
    for (const worker of workers.values()) await worker.terminate().catch(() => {});
    process.disconnect();
  }
});
