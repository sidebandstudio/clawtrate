/**
 * Quotes and dashes as a keyboard has them, for comparing words. An iPhone types ’ for ', and a model
 * writes “ ”, – and the hyphen that never breaks a line. One character for one, so places stay.
 */
export const typedMarks = (text: string): string =>
  text.replace(/[\u02bc\u2010-\u2015\u2018-\u201f\u2212]/g, (mark) =>
    "ʼ‘’‚‛".includes(mark) ? "'" : "“”„‟".includes(mark) ? '"' : "-",
  );
