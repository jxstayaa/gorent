// Office files kept by the agency. Bytes are checked the same way as ID scans.

export const MAX_AGENCY_BYTES = 8 * 1024 * 1024;

const TYPES = {
  'image/jpeg': { ext: '.jpg', start: '/9j/' },
  'image/png': { ext: '.png', start: 'iVBORw0KGgo' },
  'image/webp': { ext: '.webp', start: 'UklGR' },
  'application/pdf': { ext: '.pdf', start: 'JVBERi0' },
};

export function validateAgencyFile(file) {
  const spec = TYPES[file?.type];
  const name = typeof file?.name === 'string' ? file.name.replace(/[\\/]/g, ' ').replace(/[\r\n"]/g, '').trim() : '';
  if (!spec || !name || name.length > 200) throw new Error('Use a PDF, JPG, PNG or WebP (8 MB max)');
  if (typeof file.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data) || file.data.length % 4 !== 0) throw new Error('Invalid file data');
  const size = file.data.length * 3 / 4 - (file.data.endsWith('==') ? 2 : file.data.endsWith('=') ? 1 : 0);
  if (size > MAX_AGENCY_BYTES || size < 4) throw new Error('File must be between 4 bytes and 8 MB');
  if (!file.data.startsWith(spec.start)) throw new Error('File content does not match its type');
  return { name, type: file.type, data: file.data, size, ext: spec.ext };
}
