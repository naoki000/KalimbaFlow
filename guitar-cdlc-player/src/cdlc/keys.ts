// Publicly documented Rocksmith 2014 archive keys (as used by the open-source community tools
// Rocksmith2014.NET (MIT), psarcjs (MIT) and the Rocksmith Custom Song Toolkit).
const hex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));

export const PSARC_TOC_KEY = hex('C53DB23870A1A2F71CAE64061FDD0E1157309DC85204D4C5BFDF25090DF2572C');
export const SNG_KEY_PC = hex('CB648DF3D12A16BF71701414E69619EC171CCA5D2A142E3E59DE7ADDA18A3A30');
export const SNG_KEY_MAC = hex('9821330E34B91F70D0A48CBD625993126970CEA09192C0E6CDA676CC9838289D');
