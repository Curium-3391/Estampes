// The demo's picture: an invented circuit board drawn here, so no photo of
// anyone's is needed. PARTS is the ground truth the scripted assistant reads.
export const WIDTH = 1200, HEIGHT = 800;

export const PARTS = {
  U1: { rect: [430, 270, 710, 550], en: "the main chip U1", zh: "主晶片 U1" },
  U2: { rect: [855, 520, 1015, 640], en: "the voltage regulator U2", zh: "穩壓器 U2" },
  Y1: { rect: [800, 260, 960, 330], en: "the crystal Y1", zh: "石英震盪器 Y1" },
  J1: { rect: [50, 300, 230, 500], en: "the USB connector J1", zh: "USB 接頭 J1" },
  C1: { rect: [300, 600, 380, 690], en: "capacitor C1", zh: "電容 C1" },
  C2: { rect: [430, 600, 510, 690], en: "capacitor C2", zh: "電容 C2" },
  D1: { rect: [980, 130, 1050, 190], en: "the LED D1", zh: "LED D1" },
  J2: { rect: [330, 60, 870, 130], en: "the pin header J2", zh: "排針 J2" },
};

const chip = (x, y, w, h, pins, text) => {
  let out = "";
  for (let i = 0; i < pins; i++) {
    const py = y + 14 + (i * (h - 28)) / Math.max(1, pins - 1);
    out += `<rect x="${x - 18}" y="${py - 5}" width="18" height="10" fill="#d9d9d9"/><rect x="${x + w}" y="${py - 5}" width="18" height="10" fill="#d9d9d9"/>`;
  }
  out += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#20242a"/><circle cx="${x + 18}" cy="${y + 18}" r="6" fill="#777"/>`;
  return out + text.map((t, i) => `<text x="${x + w / 2}" y="${y + h / 2 + i * 28 - (text.length - 1) * 14 + 7}" text-anchor="middle" fill="#cfd3d8" font-size="22">${t}</text>`).join("");
};
const silk = (x, y, t) => `<text x="${x}" y="${y}" fill="#eef5ee" font-size="24">${t}</text>`;

export function boardSvg() {
  let traces = "";
  for (const d of ["M230 360 H330 L390 300 H430", "M230 440 H340 L390 500 H430", "M710 300 H760 L800 285", "M710 330 H760 L800 315",
    "M710 500 H780 L855 560", "M935 520 V420 L1015 340 V190", "M480 270 V190 L440 130", "M560 270 V130", "M640 270 V190 L700 130",
    "M340 600 V560 L430 480", "M470 600 V550", "M855 610 H600 L570 550"]) traces += `<path d="${d}" fill="none" stroke="#2f9e62" stroke-width="9"/>`;
  let header = `<rect x="330" y="60" width="540" height="70" fill="#111"/>`;
  for (let i = 0; i < 10; i++) header += `<rect x="${352 + i * 53}" y="80" width="20" height="30" fill="#d8b24a"/>`;
  const cap = (x) => `<circle cx="${x}" cy="645" r="40" fill="#8a8f98"/><circle cx="${x}" cy="645" r="29" fill="#c8ccd2"/><path d="M${x - 16} 645 H${x + 16}" stroke="#555" stroke-width="5"/>`;
  let holes = "";
  for (const [x, y] of [[60, 60], [1140, 60], [60, 740], [1140, 740]]) holes += `<circle cx="${x}" cy="${y}" r="24" fill="#d8b24a"/><circle cx="${x}" cy="${y}" r="12" fill="#222"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="sans-serif">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#17663f"/>${traces}${holes}${header}
<rect x="50" y="300" width="180" height="200" rx="6" fill="#b9bec6"/><rect x="70" y="340" width="90" height="120" fill="#555b64"/>
${chip(430, 270, 280, 280, 9, ["DEMO-328", "2615"])}${chip(855, 520, 160, 120, 3, ["REG 3V3"])}
<rect x="800" y="260" width="160" height="70" rx="35" fill="#cfd3d8"/><text x="880" y="303" text-anchor="middle" fill="#444" font-size="22">16.000</text>
${cap(340)}${cap(470)}
<rect x="980" y="130" width="70" height="60" rx="8" fill="#f2f2e8"/><circle cx="1015" cy="160" r="19" fill="#e5484d"/>
${silk(110, 540, "J1")}${silk(882, 370, "Y1")}${silk(1040, 670, "U2")}${silk(545, 590, "U1")}${silk(326, 735, "C1")}${silk(456, 735, "C2")}${silk(930, 165, "D1")}${silk(885, 105, "J2")}
<text x="600" y="765" text-anchor="middle" fill="#bfe3cc" font-size="22">ESTAMPES DEMO BOARD · not a real product</text></svg>`;
}
