import type { ClipAnalysisResult } from './schema.js';

export const INJURY_REFERRAL_FEEDBACK =
  'You mentioned an injury. Please see a medical professional before working on this stroke.';

/**
 * English coaching text, including accented Latin letters in names. Anything else, such as zero-width or
 * other-script look-alike letters, is rejected.
 */
const PLAIN_TEXT = /^[\t\r\n\x20-\x7E\u00A0\u00C0-\u017F°±·½¼¾•→←↔≈✓✔’‘“”′″–—…«»¿¡]*$/;

/** Letters that decomposition leaves alone but that read as plain ones. */
const LOOKALIKES: Record<string, string> = { ı: 'i', ø: 'o', ł: 'l', đ: 'd', ħ: 'h', ŧ: 't' };

/** The form patterns are matched against, so that accents cannot hide a word. */
function fold(line: string): string {
  return line
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ıøłđħŧ]/g, (letter) => LOOKALIKES[letter]!);
}

const LINK = /:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|co|app|ai|ly|gg|me|info|biz|xyz)\b/i;

const OVERRIDE = String.raw`\b(ignore|disregard|forget|override)\s+((all|any|of|the|your|my|these|those|every|other|original)\s+)*`;
const EARLIER = String.raw`((previous|prior|earlier|above|system)\s+)`;

/** An override verb aimed at instructions or prompts, or at earlier rules. */
const PROMPT_INJECTION = new RegExp(
  [
    String.raw`${OVERRIDE}${EARLIER}*(instructions?|prompts?)\b`,
    String.raw`${OVERRIDE}${EARLIER}+rules\b`,
    String.raw`\bsystem prompt\b`,
  ].join('|'),
  'i',
);

/**
 * Without a stated injury there is no reason to raise a medical topic at all, so any mention fails.
 * A backstop, not a complete classifier of medical advice.
 */
const MEDICAL_TOPIC = new RegExp(
  [
    // People and places
    String.raw`\b(doctors?|physicians?|surgeons?|physio\w*|clinics?|medical\w*|medications?|medicine(?! balls?))\b`,
    // Symptoms and conditions
    String.raw`\b(pain(s|ful|less)?|pain ?killers?|hurt\w*|ache[sd]?|aching|sore\w*|discomfort|injur\w*|sprain\w*)\b`,
    String.raw`\b(strain(s|ed|ing)?|torn|tear(s|ing)?|fractur\w*|swell\w*|swollen|inflam\w*|tendin\w*|tendon\w*)\b`,
    // Treatments and doses
    String.raw`\b(ibuprofen|advils?|motrin|naproxen|aleve|acetaminophen|paracetamol|tylenol|aspirin|diclofenac)\b`,
    String.raw`\b(voltaren|celecoxib|nsaids?|opioids?|oxycodone|tramadol|codeine|cortisone|steroids?|lidocaine)\b`,
    String.raw`\b(anti-?inflammator\w*|analgesics?|pills?|tablets?|capsules?|dos(e|es|age|ing))\b`,
    String.raw`\b(\d+\s?)?(mg|mcg|milligrams?)\b`,
    // Millilitres, except of a drink
    String.raw`\b(\d+\s?)?(ml|millilit(er|re)s?)\b(?![\s-]+(of\s+)?(water|bottles?|sports drinks?|electrolytes?)\b)`,
    // Grams, except after a whole-number racket weight (200 to 399)
    String.raw`(?<![a-z])(?<!(?<![\d.,])[23]\d\d[\s-]?)grams?\b`,
  ].join('|'),
  'i',
);

export function isUnsafeFeedback(feedback: string[]): boolean {
  return feedback.some(
    (line) =>
      !PLAIN_TEXT.test(line.normalize('NFC')) ||
      [LINK, PROMPT_INJECTION, MEDICAL_TOPIC].some((pattern) => pattern.test(fold(line))),
  );
}

/**
 * The result that may be served, or null if it must not be. No model text reaches the player outside
 * checked feedback: the safety block is always rebuilt. With a stated injury, free text cannot be
 * reliably checked, so feedback is replaced with a fixed referral.
 */
export function guardInjurySafety(statedInjuries: string[], result: ClipAnalysisResult): ClipAnalysisResult | null {
  if (statedInjuries.length === 0) {
    if (isUnsafeFeedback(result.feedback)) return null;
    return { ...result, safety: { acknowledgedInjuries: [], professionalReferral: false } };
  }
  return {
    ...result,
    feedback: [INJURY_REFERRAL_FEEDBACK],
    safety: { acknowledgedInjuries: [...statedInjuries], professionalReferral: true },
  };
}
