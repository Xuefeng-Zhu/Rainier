export const places = {
  clinton: [272, 57, "Clinton"],
  mukilteo: [343, 75, "Mukilteo"],
  kingston: [226, 126, "Kingston"],
  edmonds: [316, 122, "Edmonds"],
  bainbridge: [218, 211, "Bainbridge", "bainbridge island", "winslow"],
  bremerton: [163, 246, "Bremerton"],
  seattle: [302, 231, "Seattle", "downtown seattle", "colman dock", "coleman dock", "pier 50", "seattle ferry terminal"],
  slu: [319, 206, "", "south lake union", "slu", "westlake station", "westlake"],
  pioneer: [312, 240, "", "pioneer square", "king street station", "international district", "chinatown"],
  fauntleroy: [267, 287, "Fauntleroy", "west seattle"],
  vashon: [230, 293, "Vashon", "vashon island"],
  southworth: [193, 279, "Southworth"],
  tahlequah: [224, 354, "", "tahlequah"],
  tacoma: [225, 376, "Tacoma", "point defiance"],
  redmond: [437, 179, "Redmond", "redmond technology", "downtown redmond", "overlake"],
  bellevue: [414, 229, "Bellevue", "downtown bellevue", "bellevue downtown", "south bellevue"],
  mercer: [379, 263, "", "mercer island"],
  sr520: [373, 199, "SR 520", "520", "sr520", "sr 520 bridge", "520 bridge"],
  i90: [369, 249, "I-90", "i90", "interstate 90"],
  seatac: [307, 343, "", "seatac", "sea tac", "sea tac airport"],
  anglelake: [304, 361, "", "angle lake"],
  northgate: [327, 168, "", "northgate"],
  lynnwood: [340, 118, "", "lynnwood"],
  lumen: [315, 249, "Lumen Field"],
  tmobile: [326, 278, "T-Mobile Park"],
  climatepledge: [294, 205, "Climate Pledge Arena"],
  husky: [347, 178, "Husky Stadium"],
};

export const crossings = [
  ["clinton", "mukilteo"], ["kingston", "edmonds"], ["bainbridge", "seattle"],
  ["bremerton", "seattle"], ["southworth", "vashon", "fauntleroy"], ["tahlequah", "tacoma"],
  ["slu", "sr520", "redmond"], ["pioneer", "i90", "mercer", "bellevue"],
];
export const coastlines = [
  "M0 11H128L130 35 147 50 153 66 138 81 113 85 104 99 131 113 159 98 186 98 204 109 226 126 220 141 200 142 188 156 197 172 181 192 165 194 148 218 156 237 163 246 134 253 120 243 100 244 89 261 128 268 157 268 179 271 193 279 183 295 170 307 184 329 169 352 174 367 190 379 193 398H0Z",
  "M191 0H278L284 24 282 42 272 57 257 61 245 46 246 31 224 27 217 15Z",
  "M372 0H480V398H208L213 386 225 376 243 365 254 358 268 358 271 338 284 325 282 305 267 287 269 266 283 250 291 249 291 238 302 231 299 217 287 210 290 198 302 187 305 169 315 152 313 136 316 122 332 102 335 88 343 75 348 55 363 45 361 25Z",
  "M201 169 215 166 227 179 221 193 226 204 218 211 202 219 195 208 200 199 193 188Z",
  "M227 281 236 284 230 293 236 307 229 322 235 335 227 345 224 354 215 349 215 335 207 318 214 304 213 292Z",
];
export const lake = "M367 143 378 148 383 168 380 189 387 208 385 226 394 243 389 257 392 273 382 292 371 310 364 295 368 278 361 266 365 249 359 229 365 211 360 194 367 182 363 168Z";
export const mapLabels = {
  clinton: [260, 54, "end"], mukilteo: [355, 74], kingston: [213, 121, "end"],
  edmonds: [328, 121], bainbridge: [223, 189], bremerton: [152, 233, "end"],
  seattle: [317, 225], fauntleroy: [278, 285], vashon: [238, 320],
  southworth: [180, 290, "end"], tacoma: [243, 379],
  redmond: [462, 167, "end"], bellevue: [422, 230],
  sr520: [375, 186, "middle"], i90: [343, 257, "middle"],
};
const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const aliases = Object.entries(places).flatMap(([id, [, , title, ...names]]) =>
  [title, ...names].filter(Boolean).map((name) => ({ id, name: normalize(name) })))
  .sort((a, b) => b.name.length - a.name.length);

export function mapPlaces(text) {
  const words = ` ${normalize(text)} `;
  const matches = [];
  const seen = new Set();
  const occupied = [];
  for (const { id, name } of aliases) {
    const start = words.indexOf(` ${name} `);
    const end = start + name.length + 1;
    if (start < 0 || occupied.some(([from, to]) => start < to && from < end)) continue;
    occupied.push([start, end]);
    if (!seen.has(id)) matches.push({ id, start });
    seen.add(id);
  }
  return matches.sort((a, b) => a.start - b.start).map(({ id }) => id);
}

export function routePath(stops) {
  if (stops.length < 2) return "";
  return stops.map((stop, i) => `${i ? "L" : "M"}${places[stop].slice(0, 2).join(" ")}`).join(" ");
}
