// Arabic → English spelling for names and places read from ID documents.
// Arabic script leaves out short vowels, so a letter-by-letter reading can only approximate a name.
// Common names therefore use the spelling Lebanese documents usually give them; the rest follow simple rules
// and the operator corrects them before saving.

// Keys use the same spelling normalisation as the matching below (no hamza, ة → ه, ى → ي).
const KNOWN = {
  // given names
  احمد: 'Ahmad', محمد: 'Mohamad', محمود: 'Mahmoud', مصطفي: 'Moustafa', علي: 'Ali', حسن: 'Hassan', حسين: 'Hussein',
  خضر: 'Khodor', خليل: 'Khalil', ابراهيم: 'Ibrahim', اسماعيل: 'Ismail', يوسف: 'Youssef', يونس: 'Younes', موسي: 'Moussa',
  عيسي: 'Issa', جورج: 'Georges', جوزيف: 'Joseph', انطوان: 'Antoine', الياس: 'Elias', ميشال: 'Michel', شربل: 'Charbel',
  طوني: 'Tony', بيار: 'Pierre', جان: 'Jean', فادي: 'Fadi', رامي: 'Rami', سامي: 'Sami', هادي: 'Hadi', وليد: 'Walid',
  خالد: 'Khaled', عمر: 'Omar', عثمان: 'Osman', بلال: 'Bilal', جمال: 'Jamal', كمال: 'Kamal', نبيل: 'Nabil', وسيم: 'Wassim',
  رواد: 'Rawad', زياد: 'Ziad', رياض: 'Riad', فؤاد: 'Fouad', فواد: 'Fouad', عماد: 'Imad', جهاد: 'Jihad', مازن: 'Mazen',
  حسام: 'Houssam', هشام: 'Hicham', عصام: 'Issam', سليم: 'Salim', سمير: 'Samir', منير: 'Mounir', نادر: 'Nader', ماهر: 'Maher',
  طارق: 'Tarek', توفيق: 'Toufic', رفيق: 'Rafic', شفيق: 'Chafic', صبري: 'Sabri', بدري: 'Badri', فايز: 'Fayez', هايل: 'Hayel',
  قاسم: 'Kassem', هاني: 'Hani', رضا: 'Rida', مهدي: 'Mahdi', عباس: 'Abbas', جعفر: 'Jaafar', صالح: 'Saleh', سعيد: 'Said',
  كريم: 'Karim', رحمن: 'Rahman', الله: 'Allah', عبدالله: 'Abdallah', نور: 'Nour', ربيع: 'Rabih', وائل: 'Wael', وايل: 'Wael',
  // female given names
  فاطمه: 'Fatima', زينب: 'Zeinab', مريم: 'Mariam', نوره: 'Noura', ليلي: 'Leila', هدي: 'Hoda', رنا: 'Rana', ريم: 'Reem',
  سارا: 'Sara', ساره: 'Sara', رشا: 'Racha', رانيا: 'Rania', لينا: 'Lina', دانا: 'Dana', هبه: 'Hiba', ماريا: 'Maria',
  اودات: 'Audette', وفاء: 'Wafaa', وفا: 'Wafaa', فرح: 'Farah', سميره: 'Samira', نجوي: 'Najwa', منال: 'Manal', غاده: 'Ghada',
  // family names
  عازوري: 'Azoury', خوري: 'Khoury', الخوري: 'El Khoury', حداد: 'Haddad', زعيتر: 'Zaiter', كفوري: 'Kfoury',
  الحاج: 'El Hajj', حجازي: 'Hijazi', شمص: 'Chamas', مقداد: 'Moukdad', بدرا: 'Badra', الشاعر: 'El Chaer',
  // places
  بيروت: 'Beirut', طرابلس: 'Tripoli', صيدا: 'Saida', صور: 'Tyre', جبيل: 'Byblos', جونيه: 'Jounieh', زحله: 'Zahle',
  بعلبك: 'Baalbek', النبطيه: 'Nabatieh', الاشرفيه: 'Achrafieh', الحمرا: 'Hamra', المزرعه: 'Mazraa', الحريشه: 'Haricheh',
  الضاحيه: 'Dahieh', زغرتا: 'Zgharta', دمشق: 'Damascus', لبنان: 'Lebanon', قاقعيه: 'Kakaiyeh', الصنوبر: 'El Snoubar',
};

// Family names spelled differently from the same word as a first name; used for the last word only.
const FAMILY = { جمال: 'Jammal', حسن: 'Hassan', كمال: 'Kamal' };

const LETTERS = {
  ا: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'z', ر: 'r', ز: 'z', س: 's', ش: 'ch', ص: 's',
  ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', ء: '', ئ: '', پ: 'p', گ: 'g', ڤ: 'v',
};

const normalise = (word) => word.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و');
const capital = (word) => word.replace(/(^|[ -])(\p{L})/gu, (_, sep, c) => sep + c.toUpperCase());
const isVowelLetter = (c) => c === 'ا' || c === 'و' || c === 'ي';

/** Rule-based reading for a word that is not in the dictionary. */
function spell(word) {
  const chars = [...word];
  let out = '';
  chars.forEach((c, i) => {
    const prev = chars[i - 1], next = chars[i + 1];
    if (c === 'ه' && !next && i > 0) { out += 'eh'; return; } // final ة/ه: Fatmeh, Nabatieh
    if (c === 'و') { out += !prev || isVowelLetter(next) ? 'w' : 'ou'; return; }
    if (c === 'ي') { out += !prev || isVowelLetter(next) ? 'y' : 'i'; return; }
    if (c === 'ا') { out += !prev ? 'a' : prev === 'ا' ? '' : 'a'; return; }
    out += LETTERS[c] ?? '';
    // Short vowels are not written; supply one between two consonants so the word can be read aloud.
    if (next && i < chars.length - 2 && !isVowelLetter(c) && !isVowelLetter(next) && LETTERS[c] !== '') out += 'a';
  });
  return out;
}

function word(original) {
  const w = normalise(original);
  if (KNOWN[w]) return KNOWN[w];
  if (w.startsWith('ال') && w.length > 3) return `El ${capital(KNOWN[w.slice(2)] || spell(w.slice(2)))}`;
  return capital(spell(w));
}

/** Converts the Arabic words in a name or place to English spelling. Latin words pass through unchanged. */
export function transliterateArabic(text) {
  if (!/\p{Script=Arabic}/u.test(text || '')) return text;
  const words = String(text).trim().split(/\s+/);
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = normalise(words[i]);
    if (!/\p{Script=Arabic}/u.test(w)) { out.push(words[i]); continue; }
    // عبد + الكريم → Abdul Karim; عبدالكريم written as one word too.
    if (w === 'عبد' && words[i + 1]) { out.push(`Abdul ${word(normalise(words[++i]).replace(/^ال/, ''))}`); continue; }
    if (w.startsWith('عبدال') && w.length > 5 && !KNOWN[w]) { out.push(`Abdul ${word(w.slice(5))}`); continue; }
    out.push(i > 0 && i === words.length - 1 && FAMILY[w] ? FAMILY[w] : word(words[i]));
  }
  return out.join(' ').replace(/\s+/g, ' ');
}
