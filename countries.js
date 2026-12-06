// BR Live Chat — country list for the AVACS-style country/region picker (v38).
// Standard English country names (Title Case; the picker displays them
// UPPERCASE like AVACS). Loaded as a classic script before app.js.
// Grouping follows AVACS video 6: A, B, C, D, E, F, G, H, I, J, K, L, M,
// N, O, P, Q, R, S, T, U, V, Y, Z — plus a W group for Western Sahara,
// the only country AVACS's group buttons leave homeless (no W or X
// button in the video; X has no countries at all).
const COUNTRIES = [
  // A
  "Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda",
  "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan",
  // B
  "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize",
  "Benin", "Bhutan", "Bolivia", "Bosnia and Herzegovina", "Botswana", "Brazil",
  "Brunei", "Bulgaria", "Burkina Faso", "Burundi",
  // C
  "Cambodia", "Cameroon", "Canada", "Cape Verde", "Central African Republic",
  "Chad", "Chile", "China", "Colombia", "Comoros", "Congo", "Costa Rica",
  "Croatia", "Cuba", "Cyprus", "Czech Republic",
  // D
  "Democratic Republic of the Congo", "Denmark", "Djibouti", "Dominica",
  "Dominican Republic",
  // E
  "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia",
  "Eswatini", "Ethiopia",
  // F
  "Fiji", "Finland", "France",
  // G
  "Gabon", "Gambia", "Georgia", "Germany", "Ghana", "Greece", "Grenada",
  "Guatemala", "Guinea", "Guinea-Bissau", "Guyana",
  // H
  "Haiti", "Honduras", "Hungary",
  // I
  "Iceland", "India", "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy",
  // J
  "Jamaica", "Japan", "Jordan",
  // K
  "Kazakhstan", "Kenya", "Kiribati", "Kuwait", "Kyrgyzstan",
  // L
  "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein",
  "Lithuania", "Luxembourg",
  // M
  "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta",
  "Marshall Islands", "Mauritania", "Mauritius", "Mexico", "Micronesia",
  "Moldova", "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar",
  // N
  "Namibia", "Nauru", "Nepal", "Netherlands", "New Zealand", "Nicaragua",
  "Niger", "Nigeria", "North Korea", "North Macedonia", "Norway",
  // O
  "Oman",
  // P
  "Pakistan", "Palau", "Palestine", "Panama", "Papua New Guinea", "Paraguay",
  "Peru", "Philippines", "Poland", "Portugal",
  // Q
  "Qatar",
  // R
  "Romania", "Russia", "Rwanda",
  // S
  "Saint Kitts and Nevis", "Saint Lucia", "Saint Vincent and the Grenadines",
  "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal",
  "Serbia", "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia",
  "Solomon Islands", "Somalia", "South Africa", "South Korea", "South Sudan",
  "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden", "Switzerland", "Syria",
  // T
  "Taiwan", "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo",
  "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu",
  // U
  "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom",
  "United States", "Uruguay", "Uzbekistan",
  // V
  "Vanuatu", "Vatican City", "Venezuela", "Vietnam",
  // W
  "Western Sahara",
  // Y
  "Yemen",
  // Z
  "Zambia", "Zimbabwe"
];

// AVACS letter groups (video 6): each label covers the letters shown.
// Labels use AVACS's comma style ("D, E", "H, I, J") — plus a W
// group for Western Sahara, the only country AVACS's group buttons
// leave homeless (no W or X button in the video; X has no countries
// at all).
const COUNTRY_GROUPS = [
  { label: "A", letters: "A" },
  { label: "B", letters: "B" },
  { label: "C", letters: "C" },
  { label: "D, E", letters: "DE" },
  { label: "F", letters: "F" },
  { label: "G", letters: "G" },
  { label: "H, I, J", letters: "HIJ" },
  { label: "K, L", letters: "KL" },
  { label: "M", letters: "M" },
  { label: "N, O", letters: "NO" },
  { label: "P, Q", letters: "PQ" },
  { label: "R", letters: "R" },
  { label: "S", letters: "S" },
  { label: "T", letters: "T" },
  { label: "U", letters: "U" },
  { label: "V, Y, Z", letters: "VYZ" },
  { label: "W", letters: "W" }
];

// Which group label a country belongs to (by first letter). Returns
// null only if the name starts with a letter no group covers (X).
function countryGroupOf(name) {
  const first = String(name || "").trim().charAt(0).toUpperCase();
  if (!first) return null;
  const g = COUNTRY_GROUPS.find(g => g.letters.includes(first));
  return g ? g.label : null;
}
function countriesInGroup(label) {
  return COUNTRIES.filter(c => countryGroupOf(c) === label);
}

// Classic scripts do not put top-level consts on window — expose the
// list explicitly so app.js (window.COUNTRIES) can read it.
window.COUNTRIES = COUNTRIES;
window.COUNTRY_GROUPS = COUNTRY_GROUPS;
window.countryGroupOf = countryGroupOf;
window.countriesInGroup = countriesInGroup;
