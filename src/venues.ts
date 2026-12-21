// Short venue names ("CVPR", "NeurIPS", "TKDE"), from whatever DBLP, OpenAlex or the
// crawler wrote. The database keeps the original text; the app shows and groups by
// the short name, and uses it for PDF folders.

const RULES: [RegExp, string][] = [
  // Conferences (full names, as OpenAlex writes them)
  [/computer vision and pattern recognition workshops?/i, "CVPRW"],
  [/computer vision and pattern recognition/i, "CVPR"],
  [/international conference on computer vision/i, "ICCV"],
  [/european conference on computer vision/i, "ECCV"],
  [/neural information processing systems|^neurips|^nips$/i, "NeurIPS"],
  [/international conference on machine learning(?! and applications)/i, "ICML"],
  [/learning representations/i, "ICLR"],
  [/aaai conference on artificial intelligence/i, "AAAI"],
  [/international joint conference on artificial intelligence/i, "IJCAI"],
  [/knowledge discovery (and|&) data mining/i, "KDD"],
  [/winter conference on applications of computer vision/i, "WACV"],
  [/international conference on pattern recognition/i, "ICPR"],
  [/conference on robot learning/i, "CoRL"],
  [/robotics and automation/i, "ICRA"],
  [/acoustics, speech,? and signal processing/i, "ICASSP"],
  [/international conference on image processing/i, "ICIP"],
  [/international conference on data engineering/i, "ICDE"],
  [/artificial intelligence and statistics/i, "AISTATS"],
  [/the web conference|world wide web/i, "WWW"],
  // Journals (DBLP abbreviations and full names)
  [/^corr$|^arxiv/i, "arXiv"],
  [/trans(\.|actions on) knowl(\.|edge and) data eng|^tkde/i, "TKDE"],
  [/trans(\.|actions on) pattern anal(\.|ysis and) mach(\.|ine) intell/i, "TPAMI"],
  [/trans(\.|actions on) image process/i, "TIP"],
  [/trans(\.|actions on) multim/i, "TMM"],
  [/trans(\.|actions on) intell(\.|igent) transp/i, "T-ITS"],
  [/acm trans(\.|actions on) knowl(\.|edge) discov/i, "TKDD"],
  [/int(\.|ernational) j(\.|ournal of) comput(\.|er) vis/i, "IJCV"],
  [/pattern recognit(\.|ion) lett/i, "PRL"],
  [/^pattern recognit(\.|ion)$/i, "PR"],
  [/data min(\.|ing) knowl(\.|edge) discov/i, "DMKD"],
  [/proc(\.|eedings of the) vldb endow/i, "PVLDB"],
  [/^vldb j/i, "VLDBJ"],
  [/very large data bases/i, "VLDB"],
];

export function shortVenue(venue: string | null | undefined): string {
  const v = (venue ?? "").trim();
  if (!v) return "";
  return RULES.find(([re]) => re.test(v))?.[1] ?? v;
}
