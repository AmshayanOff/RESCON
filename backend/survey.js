// RESCON survey logic: multilingual form, 12 employee referrals, one response per IP (hashed).
// Supports PostgreSQL (via db adapter) with automatic fallback to local JSON file storage.
const crypto = require("crypto");
const fs = require("fs");
const { writeJsonAtomic } = require("./db");

const TYPES = ["consent", "text", "textarea", "number", "choice", "multi", "scale"];

function Q(id, type, label, options, sv, extra) {
  const q = { id, type, label, required: true, ...(options ? { options } : {}), ...(extra || {}) };
  q.tr = { sv: { label: sv[0], ...(options ? { options: sv[1] } : {}) } };
  return q;
}

const DEFAULT_FORM = {
  title: "Healthcare Equity Survey",
  intro: "Participation in this nationwide survey is entirely voluntary. This research is conducted independently under the auspices of the research consultation company RESCON to analyze public awareness, sociodemographic trends, and attitudes surrounding demographic and gender equity in healthcare and pharmaceutical development. Your privacy is 100% protected. This survey is completely anonymous. Please do not write your name or any personal details. Responses are analyzed strictly at a macro-aggregated level, meaning no individual can ever be identified. By completing this questionnaire you consent to this anonymous data processing. You have the right to stop participating at any time before submitting. Thank you for contributing to scientific data excellence.",
  about: "This nationwide study is directed independently by Prof. Kutty Selva Nandakumar, PhD, Dr. Med. Sc, through the research consultation company RESCON. Prof. Nandakumar is an internationally recognized scientist and a lifelong Docent in Medical Inflammation Science at the Karolinska Institute from 2011 onwards with 11400+ citations (h-index: 56). He possesses an extensive academic background, including roles as a former researcher at Lund University, former professor at Southern Medical University (Guangzhou, China), and former senior lecturer at Halmstad University.\n\nPlease note that neither Karolinska Institute, Lund University, nor Halmstad University are formal partners or endorsers of this independent study. Collected data will be used to advance independent scientific publication and may support external clinical diversity strategies for inclusive drug development.",
  langs: [{ code: "en", name: "English" }, { code: "sv", name: "Svenska" }],
  ui: {
    en: { studyTitle: "Scientific survey", tagline: "A nationwide, anonymous study on health equity and fair medicine for everyone in Sweden.", start: "Start the Survey", langLabel: "Choose your language / V\u00e4lj spr\u00e5k", privacyLink: "Privacy", privacyTitle: "Privacy", privacyText: "This survey is voluntary and anonymous. We do not ask for your name or contact details. Answers are analysed only in aggregate, so no individual can be identified. To prevent repeat entries from the same device, a scrambled (hashed) version of your network address is stored; it cannot be turned back into your address. Questions about this study: resconirc@gmail.com.", submit: "Submit", thanks: "Thank you!", thanksText: "Your answers have been recorded.", required: "Please answer all required questions.", upTo: "Select up to {n}", about: "Meet the researcher", privacy: "To prevent repeat entries, a scrambled (hashed) version of your network address is stored. It cannot be turned back into your address. Your answers are anonymous.", loading: "Loading…", DEVICE_USED: "This device or network has already submitted the survey. Thank you for taking part!", REF_INVALID: "This survey link is not active. Please scan the QR code you were given again.", NET: "Could not reach the server. Please check your connection and try again.", INVALID: "Please check your answers and try again.", consentNote: "required" },
    sv: { studyTitle: "Vetenskaplig enk\u00e4t", tagline: "En nationell, anonym studie om h\u00e4lsoj\u00e4mlikhet och r\u00e4ttvis medicin f\u00f6r alla i Sverige.", start: "Starta enk\u00e4ten", langLabel: "Choose your language / V\u00e4lj spr\u00e5k", privacyLink: "Integritet", privacyTitle: "Integritet", privacyText: "Enk\u00e4ten \u00e4r frivillig och anonym. Vi fr\u00e5gar inte efter ditt namn eller dina kontaktuppgifter. Svaren analyseras endast sammanst\u00e4llt, s\u00e5 att ingen enskild person kan identifieras. F\u00f6r att f\u00f6rhindra dubbla svar fr\u00e5n samma enhet sparas en f\u00f6rvr\u00e4ngd (hashad) version av din n\u00e4tverksadress; den kan inte omvandlas tillbaka till din adress. Fr\u00e5gor om studien: resconirc@gmail.com.", submit: "Skicka in", thanks: "Tack!", thanksText: "Dina svar har registrerats.", required: "Besvara alla obligatoriska frågor.", upTo: "Välj upp till {n}", about: "Möt forskaren", privacy: "För att förhindra dubbla svar sparas en förvrängd (hashad) version av din nätverksadress. Den kan inte omvandlas tillbaka till din adress. Dina svar är anonyma.", loading: "Laddar…", DEVICE_USED: "Den här enheten eller det här nätverket har redan skickat in enkäten. Tack för att du deltog!", REF_INVALID: "Den här enkätlänken är inte aktiv. Skanna QR-koden du fick igen.", NET: "Kunde inte nå servern. Kontrollera anslutningen och försök igen.", INVALID: "Kontrollera dina svar och försök igen.", consentNote: "obligatoriskt" },
  },
  tr: {
    sv: {
      title: "Enkät om hälsojämlikhet",
      intro: "Deltagandet i den här nationella enkäten är helt frivilligt. Forskningen bedrivs oberoende under ledning av forskningskonsultföretaget RESCON för att analysera allmänhetens medvetenhet, sociodemografiska trender och attityder kring jämlikhet mellan kön och demografiska grupper inom sjukvård och läkemedelsutveckling. Din integritet är 100 % skyddad. Enkäten är helt anonym. Skriv inte ditt namn eller några personuppgifter. Svaren analyseras uteslutande på makroaggregerad nivå, vilket innebär att ingen enskild person någonsin kan identifieras. Genom att fylla i enkäten samtycker du till denna anonyma databehandling. Du har rätt att sluta delta när som helst innan du skickar in. Tack för att du bidrar till vetenskaplig datakvalitet.",
      about: "Den här nationella studien leds oberoende av Prof. Kutty Selva Nandakumar, PhD, Dr. Med. Sc, genom forskningskonsultföretaget RESCON. Prof. Nandakumar är en internationellt erkänd forskare och docent på livstid i medicinsk inflammationsvetenskap vid Karolinska Institutet från 2011, med över 11 400 citeringar (h-index: 56). Han har en omfattande akademisk bakgrund, bland annat som tidigare forskare vid Lunds universitet, tidigare professor vid Southern Medical University (Guangzhou, Kina) och tidigare universitetslektor vid Högskolan i Halmstad.\n\nObservera att varken Karolinska Institutet, Lunds universitet eller Högskolan i Halmstad är formella partner till eller har godkänt denna oberoende studie. Insamlade data används för att främja oberoende vetenskaplig publicering och kan stödja externa strategier för klinisk mångfald i inkluderande läkemedelsutveckling.",
    },
  },
  questions: [
    { id: "consent", type: "consent", label: "I have read the information above and consent to anonymous data processing.", required: true, tr: { sv: { label: "Jag har läst informationen ovan och samtycker till anonym databehandling." } } },
    Q("q1", "choice", "1) General Background: Age bracket", ["18 – 29", "30 – 49", "50 – 64", "65 +"], ["1) Allmän bakgrund: Åldersgrupp", ["18 – 29", "30 – 49", "50 – 64", "65 +"]]),
    Q("q2", "multi", "2) Community Engagement & Local Needs: (Select top 3 areas for local improvement)", ["Healthcare Access", "Education and Research resources", "Infrastructure & housing", "Integration & community safety", "Support for local business"], ["2) Engagemang i närsamhället och lokala behov: (Välj de tre viktigaste områdena för lokal förbättring)", ["Tillgång till hälso- och sjukvård", "Utbildnings- och forskningsresurser", "Infrastruktur och bostäder", "Integration och trygghet i samhället", "Stöd till lokala företag"]], { max: 3 }),
    Q("q3", "choice", "3) Healthcare Decision-Makers: How well do healthcare authorities and medical institutions in Sweden understand the daily health challenges of diverse sociodemographic groups and foreign-born citizens?", ["Very well", "Fairly well", "Not so well", "Not at all"], ["3) Beslutsfattare inom vården: Hur väl förstår vårdmyndigheter och medicinska institutioner i Sverige de dagliga hälsoutmaningarna hos olika sociodemografiska grupper och utrikes födda?", ["Mycket väl", "Ganska väl", "Inte särskilt väl", "Inte alls"]]),
    Q("q4", "choice", "4) Future Focus & European Integration: What role should scientific expertise play in public health politics and the EU?", ["A decisive and much larger role", "The same role as today", "A smaller role"], ["4) Framtidsfokus och europeisk integration: Vilken roll bör vetenskaplig expertis spela i folkhälsopolitiken och inom EU?", ["En avgörande och mycket större roll", "Samma roll som idag", "En mindre roll"]]),
    Q("q5", "choice", "5) Biological Differences in Research: How well does medical research account for biological differences between men and women?", ["Very well – Research is fully equitable", "Fairly well – Some consideration is given", "Inadequately – Historical male-dominated data still rules much", "Don't know"], ["5) Biologiska skillnader i forskningen: Hur väl tar medicinsk forskning hänsyn till biologiska skillnader mellan kvinnor och män?", ["Mycket väl – forskningen är fullt jämlik", "Ganska väl – viss hänsyn tas", "Otillräckligt – historiska, mansdominerade data styr fortfarande mycket", "Vet inte"]]),
    Q("q6", "choice", "6) Awareness of Side Effects: Are you aware that women suffer more drug side-effects due to historical male-dominated clinical trials?", ["Yes, I am well aware", "Yes, I have heard of it", "No, this is new information to me"], ["6) Kännedom om biverkningar: Känner du till att kvinnor drabbas av fler läkemedelsbiverkningar på grund av historiska, mansdominerade kliniska prövningar?", ["Ja, jag är väl medveten om det", "Ja, jag har hört talas om det", "Nej, det här är ny information för mig"]]),
    Q("q7", "choice", "7) Legislation on gender-equal data: How important is EU legislation mandating health research be based on gender-equal data?", ["Extremely important", "Fairly important", "Not so important"], ["7) Lagstiftning om jämställda data: Hur viktig är EU-lagstiftning som kräver att hälsoforskning bygger på jämställda data?", ["Extremt viktig", "Ganska viktig", "Inte särskilt viktig"]]),
    Q("q8", "choice", "8) Representation of Vulnerable Groups: How do you view the fact that many pediatric drugs and drugs used for pregnant women, physically compromised people, refugees, and the elderly are heavily developed based on trials conducted primarily on adult males and male animals?", ["It is an acceptable scientific standard to protect vulnerable groups", "Highly problematic because the physiological differences are mostly ignored", "A critical patient safety flaw requiring independent auditing and stricter EU legislation", "Don't know / Have not reflected on this before"], ["8) Representation av sårbara grupper: Hur ser du på att många läkemedel för barn, gravida, personer med nedsatt fysisk förmåga, flyktingar och äldre i hög grad utvecklas utifrån prövningar som huvudsakligen gjorts på vuxna män och handjur?", ["Det är en acceptabel vetenskaplig standard för att skydda sårbara grupper", "Mycket problematiskt eftersom de fysiologiska skillnaderna mestadels ignoreras", "Ett allvarligt patientsäkerhetsproblem som kräver oberoende granskning och strängare EU-lagstiftning", "Vet inte / Har inte reflekterat över detta tidigare"]]),
    Q("q9", "choice", "9) Allocation of Research Funding: Are EU research grants driven by actual medical need or political/bureaucratic negotiation?", ["Driven by actual medical need and merit", "Unfortunately driven too much by politics/bureaucracy", "Don't know"], ["9) Fördelning av forskningsmedel: Styrs EU:s forskningsanslag av verkliga medicinska behov eller av politiska/byråkratiska förhandlingar?", ["Styrs av verkliga medicinska behov och meriter", "Tyvärr styrs de för mycket av politik/byråkrati", "Vet inte"]]),
    Q("q10", "choice", "10) Trust in Ensuring Safety: Who do you trust most to ensure that new medicines and drug developments are safe and equitable for all parts of society?", ["Government regulatory bodies and policymakers", "Independent academic researchers and scientific experts", "Pharmaceutical company representatives", "Non-profit patient advocacy groups", "None of the above"], ["10) Förtroende för säkerhet: Vem litar du mest på när det gäller att säkerställa att nya läkemedel och läkemedelsutveckling är säkra och jämlika för alla delar av samhället?", ["Statliga tillsynsmyndigheter och beslutsfattare", "Oberoende akademiska forskare och vetenskapliga experter", "Företrädare för läkemedelsbolag", "Ideella patientorganisationer", "Inget av ovanstående"]]),
    Q("q11", "choice", "11) Structural Gaps in Healthcare: Do you believe there is a structural gap in the current healthcare system when it comes to addressing the specific medical needs of society's most vulnerable groups?", ["Yes, a very large gap", "Yes, to some extent", "No, the system is equitable for everyone", "Don't know"], ["11) Strukturella brister i vården: Tror du att det finns en strukturell brist i dagens sjukvårdssystem när det gäller att tillgodose de specifika medicinska behoven hos samhällets mest sårbara grupper?", ["Ja, en mycket stor brist", "Ja, till viss del", "Nej, systemet är jämlikt för alla", "Vet inte"]]),
    Q("q12", "choice", "12) Barriers to Integration: What is the biggest barrier to successful integration in Sweden today?", ["Language barriers and lack of education", "Lack of job market access and networks", "Segregation in the housing market/neighborhoods", "Lack of willingness to assimilate"], ["12) Hinder för integration: Vilket är det största hindret för framgångsrik integration i Sverige i dag?", ["Språkbarriärer och bristande utbildning", "Bristande tillgång till arbetsmarknad och nätverk", "Segregation på bostadsmarknaden/i bostadsområden", "Bristande vilja att assimilera sig"]]),
    Q("q13", "choice", "13) Funding for Public Health Studies: Do you believe public and European research funds allocate sufficient resources specifically toward studying health economics, medical equity, and inclusive drug formulation?", ["Yes, funding is appropriately balanced", "No, too little is allocated to studying underrepresented groups", "Don't know"], ["13) Finansiering av folkhälsostudier: Anser du att offentliga och europeiska forskningsmedel avsätter tillräckliga resurser specifikt för att studera hälsoekonomi, medicinsk jämlikhet och inkluderande läkemedelsformulering?", ["Ja, finansieringen är rimligt balanserad", "Nej, för lite avsätts för att studera underrepresenterade grupper", "Vet inte"]]),
    Q("q14", "choice", "14) Accessibility of Welfare Safety Nets: Do you feel that welfare safety nets meant to help the poor, refugees, disabled people, and destitute women fail in practice due to language or administrative barriers in the system?", ["The system works well and reaches everyone in need", "The system is too rigid – rules exist on paper, but without sufficient language and administrative support, the most vulnerable fall through", "The system creates a challenging bureaucratic wall for those who cannot advocate for themselves"], ["14) Tillgång till välfärdens skyddsnät: Upplever du att välfärdens skyddsnät, som ska hjälpa fattiga, flyktingar, personer med funktionsnedsättning och utblottade kvinnor, i praktiken misslyckas på grund av språkliga eller administrativa hinder i systemet?", ["Systemet fungerar bra och når alla som behöver det", "Systemet är alltför stelbent – regler finns på pappret, men utan tillräckligt språkligt och administrativt stöd faller de mest sårbara mellan stolarna", "Systemet skapar en utmanande byråkratisk mur för dem som inte kan föra sin egen talan"]]),
    Q("q15", "choice", "15) Healthcare Access for Marginalized Groups: How do you view the acute situation of extremely marginalized groups in European society regarding access to basic healthcare?", ["They receive the support that can reasonably be expected from the system", "Civil society, charities, and churches do enough; the state or EU do not need to intervene further", "There are significant structural barriers that require independent scientific review and targeted health policy reforms"], ["15) Tillgång till vård för marginaliserade grupper: Hur ser du på den akuta situationen för extremt marginaliserade grupper i det europeiska samhället när det gäller tillgång till grundläggande hälso- och sjukvård?", ["De får det stöd som rimligen kan förväntas av systemet", "Civilsamhället, välgörenhetsorganisationer och kyrkor gör tillräckligt; staten eller EU behöver inte ingripa ytterligare", "Det finns betydande strukturella hinder som kräver oberoende vetenskaplig granskning och riktade hälsopolitiska reformer"]]),
    Q("q16", "textarea", "16) Comments and suggestions: Do you have any comments or suggestions you would like to share? (optional)", null, ["16) Kommentarer och förslag: Har du några kommentarer eller förslag som du vill dela med dig av? (valfritt)"], { required: false }),
  ],
};

// ----- all survey languages, in the order shown to visitors -----
const LANG_ORDER = [["en", "English"], ["ta", "\u0ba4\u0bae\u0bbf\u0bb4\u0bcd"], ["hi", "\u0939\u093f\u0928\u094d\u0926\u0940"], ["sv", "Svenska"], ["fr", "Fran\u00e7ais"], ["es", "Espa\u00f1ol"], ["de", "Deutsch"], ["ar", "\u0627\u0644\u0639\u0631\u0628\u064a\u0629"], ["si", "\u0dc3\u0dd2\u0d82\u0dc4\u0dbd"]];
(function addTranslations() {
  const T = require("./translations");
  DEFAULT_FORM.langs = LANG_ORDER.map(([code, name]) => ({ code, name }));
  for (const [c, t] of Object.entries(T)) {
    DEFAULT_FORM.ui[c] = t.ui;
    DEFAULT_FORM.tr[c] = { title: t.title, intro: t.intro, about: t.about };
    DEFAULT_FORM.questions.forEach((q, i) => {
      const e = t.q[i];
      if (!e) return;
      q.tr = q.tr || {};
      q.tr[c] = { label: e[0], ...(e[1] ? { options: e[1] } : {}) };
    });
  }
})();

const MULTI_SCAN_DEFAULTS = new Set(["qr2", "qr02", "qr8", "qr08", "qr9", "qr09"]);
const DEFAULT_REFS = Array.from({ length: 12 }, (_, i) => {
  const code = "qr" + String(i + 1).padStart(2, "0");
  return { code, name: "QR " + (i + 1), active: true, multi: MULTI_SCAN_DEFAULTS.has(code) };
});

// IPv4 as is; IPv6 reduced to its /64 prefix (devices rotate the rest of the address).
function normIp(ip) {
  ip = String(ip || "").trim();
  if (ip.toLowerCase().startsWith("::ffff:")) ip = ip.slice(7);
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const hs = head ? head.split(":") : [];
  const ts = ip.includes("::") && tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...hs, ...Array(Math.max(8 - hs.length - ts.length, 0)).fill("0"), ...ts] : hs;
  return full.slice(0, 4).map(x => x.toLowerCase().padStart(4, "0")).join(":") + "::/64";
}

const isObj = x => x && typeof x === "object" && !Array.isArray(x);

function validateForm(f) {
  if (!isObj(f)) return "Invalid form";
  if (typeof f.title !== "string" || !f.title.trim() || f.title.length > 200) return "Title is required";
  if (typeof f.intro !== "string" || f.intro.length > 6000) return "Intro missing or too long";
  if (f.about !== undefined && (typeof f.about !== "string" || f.about.length > 6000)) return "About text too long";
  if (!Array.isArray(f.langs) || !f.langs.length || f.langs.length > 30 || f.langs.some(l => !isObj(l) || !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(l.code) || typeof l.name !== "string" || !l.name.trim())) return "langs must be a list of {code, name}";
  if (!f.langs.some(l => l.code === "en")) return "English (en) must be the first language";
  if (f.ui !== undefined && !isObj(f.ui)) return "ui must be an object";
  if (f.tr !== undefined && !isObj(f.tr)) return "tr must be an object";
  if (!Array.isArray(f.questions) || !f.questions.length || f.questions.length > 60) return "1 to 60 questions required";
  const ids = new Set();
  for (const q of f.questions) {
    if (!isObj(q) || typeof q.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(q.id) || ids.has(q.id)) return "Bad or duplicate question id";
    ids.add(q.id);
    if (!TYPES.includes(q.type)) return "Bad question type in " + q.id;
    if (typeof q.label !== "string" || !q.label.trim() || q.label.length > 800) return "Each question needs a label (" + q.id + ")";
    const choice = q.type === "choice" || q.type === "multi";
    if (choice && (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 30 || q.options.some(o => typeof o !== "string" || !o.trim() || o.length > 400))) return "Choice questions need 2 to 30 options (" + q.id + ")";
    if (q.max !== undefined && !(Number.isInteger(q.max) && q.max >= 1)) return "max must be a whole number (" + q.id + ")";
    if (q.tr !== undefined) {
      if (!isObj(q.tr)) return "tr must be an object (" + q.id + ")";
      for (const [lg, t] of Object.entries(q.tr)) {
        if (!isObj(t)) return "Bad translation in " + q.id + "/" + lg;
        if (t.label !== undefined && typeof t.label !== "string") return "Bad label translation in " + q.id + "/" + lg;
        if (t.options !== undefined && (!Array.isArray(t.options) || t.options.length !== (q.options || []).length || t.options.some(o => typeof o !== "string"))) return "Translated options must match the English options one by one (" + q.id + "/" + lg + ")";
      }
    }
  }
  return null;
}

function validateRefs(list) {
  if (!Array.isArray(list) || !list.length || list.length > 50) return "1 to 50 referrals required";
  const seen = new Set();
  for (const r of list) {
    if (!isObj(r) || typeof r.code !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/.test(r.code)) return "Subdomain codes use lowercase letters, digits and hyphens (e.g. anna)";
    if (["www", "api", "admin", "mail", "survey"].includes(r.code)) return "'" + r.code + "' is reserved";
    if (seen.has(r.code)) return "Duplicate code: " + r.code;
    seen.add(r.code);
    if (typeof r.name !== "string" || r.name.length > 100) return "Name too long";
  }
  return null;
}

function validateAnswers(form, a) {
  const clean = {};
  a = isObj(a) ? a : {};
  for (const q of form.questions) {
    const v = a[q.id], need = !!q.required;
    if (q.type === "consent") {
      if (need && v !== true) return { error: "consent" };
      clean[q.id] = v === true;
    } else if (q.type === "text" || q.type === "textarea") {
      const s = typeof v === "string" ? v.trim() : "";
      if ((need && !s) || s.length > (q.type === "text" ? 300 : 2000)) return { error: q.id };
      clean[q.id] = s;
    } else if (q.type === "number") {
      const n = v === "" || v === null || v === undefined ? null : Number(v);
      if ((n !== null && !Number.isFinite(n)) || (need && n === null)) return { error: q.id };
      clean[q.id] = n;
    } else if (q.type === "choice") {
      if (v === undefined || v === "" || v === null) { if (need) return { error: q.id }; clean[q.id] = ""; }
      else if (!q.options.includes(v)) return { error: q.id };
      else clean[q.id] = v;
    } else if (q.type === "multi") {
      const arr = Array.isArray(v) ? v : [];
      if (arr.some(x => !q.options.includes(x)) || (need && !arr.length) || (q.max && arr.length > q.max)) return { error: q.id };
      clean[q.id] = [...new Set(arr)];
    } else if (q.type === "scale") {
      const n = v === undefined || v === "" || v === null ? null : Number(v);
      if ((n !== null && !(Number.isInteger(n) && n >= 1 && n <= 5)) || (need && n === null)) return { error: q.id };
      clean[q.id] = n;
    }
  }
  return { clean };
}

function checkUserFields(name, qrs, referrals) {
  if (typeof name !== "string" || !name.trim() || name.length > 100) return "Enter the employee's name";
  if (!Array.isArray(qrs) || qrs.some(c => !referrals.some(r => r.code === c))) return "Unknown QR code selected";
  return null;
}

function mapUserRow(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    hash: u.hash,
    qrs: Array.isArray(u.qrs) ? u.qrs : [],
    active: u.active,
    createdAt: u.created_at instanceof Date ? u.created_at.toISOString() : String(u.created_at),
  };
}

function publicUser(u, referrals) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    qrs: u.qrs.filter(c => referrals.some(r => r.code === c)),
    active: u.active,
    createdAt: u.createdAt,
  };
}

function createSurvey(opts) {
  const { file, secret, db } = opts;
  const maxPerIp = opts.maxPerIp || 1;
  const windowMs = opts.windowMs === undefined ? 0 : opts.windowMs; // 0 = forever (a device may use a QR once in its life)
  const scope = opts.scope === "global" ? "global" : "qr"; // "qr": once per device per QR code; "global": once per device across all QR codes
  const rotateMs = opts.rotateMs || 0; // 0 = the QR changes only after a device scans it
  const isPg = Boolean(db && db.isPg);

  const now = () => Date.now();
  const H = x => crypto.createHmac("sha256", secret).update(String(x)).digest("hex").slice(0, 32); // raw IPs are never stored
  const keyOf = (ipH, code) => (scope === "qr" ? ipH + "|" + (code || "direct") : ipH);
  const directRef = { code: "direct", name: "Direct (no referral)", active: true };

  // ---------- file-backed state (local dev fallback when DATABASE_URL is unset) ----------
  let st = { form: DEFAULT_FORM, referrals: DEFAULT_REFS, submits: {}, responses: [], users: [], cursor: 0, cursorAt: Date.now(), seq: 1, lastAdv: "", activeQr: "qr01" };
  function loadFileState() {
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const k of Object.keys(st)) if (j[k] !== undefined) st[k] = j[k];
    } catch (e) { /* first run */ }
  }
  function saveFileState() {
    const cutoff = windowMs ? now() - windowMs : 0;
    for (const k of Object.keys(st.submits)) {
      st.submits[k] = st.submits[k].filter(t => t > cutoff);
      if (!st.submits[k].length) delete st.submits[k];
    }
    writeJsonAtomic(file, st);
  }
  const fileRecent = key => (st.submits[key] || []).filter(t => !windowMs || t > now() - windowMs).length;
  const fileRefOf = code => (code ? st.referrals.find(r => r.code === code) : directRef);

  // ---------- PostgreSQL helpers ----------
  async function pgGetConfig(q, id, fallback) {
    const { rows } = await q.query("SELECT data FROM survey_config WHERE id = $1", [id]);
    return rows[0] ? rows[0].data : fallback;
  }
  async function pgSetConfig(q, id, data) {
    await q.query(
      `INSERT INTO survey_config (id, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [id, JSON.stringify(data)]
    );
  }
  async function pgGetReferrals(q) {
    const { rows } = await q.query("SELECT code, name, active, COALESCE(multi, FALSE) AS multi FROM survey_referrals ORDER BY sort_order ASC, code ASC");
    return rows;
  }
  async function pgSaveReferrals(q, list) {
    await q.query("DELETE FROM survey_referrals");
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      await q.query(
        "INSERT INTO survey_referrals (code, name, active, multi, sort_order) VALUES ($1, $2, $3, $4, $5)",
        [r.code, r.name, r.active !== false, Boolean(r.multi), i]
      );
    }
  }
  async function pgRecent(q, key) {
    const cutoff = windowMs ? now() - windowMs : 0;
    const { rows } = windowMs
      ? await q.query("SELECT COUNT(*)::int AS cnt FROM survey_ip_limits WHERE limit_key = $1 AND created_at > $2", [key, cutoff])
      : await q.query("SELECT COUNT(*)::int AS cnt FROM survey_ip_limits WHERE limit_key = $1", [key]);
    return rows[0].cnt;
  }

  async function migrateLocalSurveyIfEmpty() {
    const { rows: formRows } = await db.query("SELECT 1 FROM survey_config WHERE id = 'form'");
    if (formRows.length) return;

    loadFileState();
    await db.withTx(async (client) => {
      await pgSetConfig(client, "form", st.form || DEFAULT_FORM);
      await pgSetConfig(client, "rotation", {
        cursor: Number(st.cursor) || 0,
        cursorAt: Number(st.cursorAt) || now(),
        seq: Number(st.seq) || 1,
        lastAdv: st.lastAdv || "",
        activeQr: st.activeQr || "qr01",
      });
      await pgSaveReferrals(client, Array.isArray(st.referrals) && st.referrals.length ? st.referrals : DEFAULT_REFS);

      for (const u of st.users || []) {
        await client.query(
          `INSERT INTO survey_users (id, email, name, hash, qrs, active, created_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
           ON CONFLICT (id) DO NOTHING`,
          [u.id, u.email, u.name, u.hash, JSON.stringify(u.qrs || []), u.active !== false, u.createdAt || new Date().toISOString()]
        );
      }

      for (const r of st.responses || []) {
        await client.query(
          `INSERT INTO survey_responses (id, submitted_at, ref_code, lang, answers, location, lat, lon, loc_source)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [r.id, r.at || new Date().toISOString(), r.ref || "direct", r.lang || "en", JSON.stringify(r.answers || {}), String(r.loc || ""), Number.isFinite(r.lat) ? r.lat : null, Number.isFinite(r.lon) ? r.lon : null, String(r.locSource || "")]
        );
      }

      for (const [key, times] of Object.entries(st.submits || {})) {
        for (const t of times || []) {
          await client.query("INSERT INTO survey_ip_limits (limit_key, created_at) VALUES ($1, $2)", [key, Number(t) || now()]);
        }
      }
    });
  }

  function mergeMissingDefaultLangs(form) {
    if (!isObj(form) || !Array.isArray(form.langs)) return false;
    let changed = false;
    form.ui = isObj(form.ui) ? form.ui : {};
    form.tr = isObj(form.tr) ? form.tr : {};
    const defQById = new Map(DEFAULT_FORM.questions.map(q => [q.id, q]));
    for (const dl of DEFAULT_FORM.langs) {
      if (form.langs.some(l => l.code === dl.code)) continue;
      form.langs.push({ code: dl.code, name: dl.name });
      if (DEFAULT_FORM.ui[dl.code]) form.ui[dl.code] = DEFAULT_FORM.ui[dl.code];
      if (DEFAULT_FORM.tr[dl.code]) form.tr[dl.code] = DEFAULT_FORM.tr[dl.code];
      for (const q of form.questions || []) {
        const dq = defQById.get(q.id);
        const dt = dq && dq.tr && dq.tr[dl.code];
        if (!dt) continue;
        if (dt.options && (!Array.isArray(q.options) || dt.options.length !== q.options.length)) continue;
        q.tr = isObj(q.tr) ? q.tr : {};
        q.tr[dl.code] = dt;
      }
      changed = true;
    }
    return changed;
  }

  async function init() {
    if (!isPg) {
      loadFileState();
      let changed = mergeMissingDefaultLangs(st.form);
      for (const r of st.referrals || []) {
        if (r.multi === undefined) {
          r.multi = MULTI_SCAN_DEFAULTS.has(r.code);
          changed = true;
        }
      }
      if (changed) saveFileState();
      return;
    }
    await migrateLocalSurveyIfEmpty();
    const curForm = await pgGetConfig(db, "form", null);
    if (curForm && mergeMissingDefaultLangs(curForm)) {
      await pgSetConfig(db, "form", curForm);
    }
    // Ensure rotation & referrals exist even if survey_config only had 'form'
    const rot = await pgGetConfig(db, "rotation", null);
    if (!rot) await pgSetConfig(db, "rotation", { cursor: 0, cursorAt: now(), seq: 1, lastAdv: "", activeQr: "qr01" });
    else if (!rot.activeQr) await pgSetConfig(db, "rotation", { ...rot, activeQr: "qr01" });
    await db.query(
      "UPDATE survey_referrals SET multi = (code IN ('qr2', 'qr02', 'qr8', 'qr08', 'qr9', 'qr09')) WHERE multi IS NULL"
    );
    await db.query("ALTER TABLE survey_referrals ALTER COLUMN multi SET DEFAULT FALSE");
    const refs = await pgGetReferrals(db);
    if (!refs.length) await pgSaveReferrals(db, DEFAULT_REFS);
  }

  async function checkRaw(q, code, ip) {
    if (!isPg) {
      const r = fileRefOf(code);
      if (!r || !r.active) return { ok: false, code: "REF_INVALID" };
      const ipH = H(normIp(ip));
      if (!r.multi && fileRecent(keyOf(ipH, code)) >= maxPerIp) return { ok: false, code: "DEVICE_USED" };
      return { ok: true, form: st.form, ipH, multi: Boolean(r.multi) };
    }
    const r = code
      ? (await q.query("SELECT code, name, active, COALESCE(multi, FALSE) AS multi FROM survey_referrals WHERE code = $1", [code])).rows[0]
      : directRef;
    if (!r || !r.active) return { ok: false, code: "REF_INVALID" };
    const ipH = H(normIp(ip));
    if (!r.multi && (await pgRecent(q, keyOf(ipH, code))) >= maxPerIp) return { ok: false, code: "DEVICE_USED" };
    const form = await pgGetConfig(q, "form", DEFAULT_FORM);
    return { ok: true, form, ipH, multi: Boolean(r.multi) };
  }

  function pickActiveQr(actives, activeQr) {
    if (!actives.length) return null;
    if (activeQr) {
      const exact = actives.find(r => r.code === activeQr);
      if (exact) return exact;
    }
    return actives.find(r => r.code === "qr01") || actives[0];
  }

  // The website shows the admin-selected QR code (defaults to qr01) and stays fixed until the admin changes it.
  async function current() {
    if (!isPg) {
      const a = st.referrals.filter(r => r.active);
      const r = pickActiveQr(a, st.activeQr);
      return r ? { code: r.code, name: r.name, seq: st.seq } : null;
    }
    const a = (await db.query("SELECT code, name FROM survey_referrals WHERE active = TRUE ORDER BY sort_order ASC, code ASC")).rows;
    const rot = await pgGetConfig(db, "rotation", { cursor: 0, cursorAt: now(), seq: 1, lastAdv: "", activeQr: "qr01" });
    const r = pickActiveQr(a, rot.activeQr);
    return r ? { code: r.code, name: r.name, seq: rot.seq || 1 } : null;
  }

  async function setCurrent(code) {
    code = String(code || "").trim().toLowerCase();
    const refs = await getReferrals();
    const r = refs.find(x => x.code === code);
    if (!r) return { ok: false, error: "Unknown QR code" };
    if (!r.active) return { ok: false, error: "QR code is inactive" };
    if (!isPg) {
      st.activeQr = r.code;
      st.seq = (st.seq || 1) + 1;
      st.cursorAt = now();
      saveFileState();
      return { ok: true, code: r.code, seq: st.seq };
    }
    return db.withTx(async (client) => {
      const rot = await pgGetConfig(client, "rotation", { cursor: 0, cursorAt: now(), seq: 1, lastAdv: "", activeQr: "qr01" });
      const nextSeq = (rot.seq || 1) + 1;
      await pgSetConfig(client, "rotation", { ...rot, activeQr: r.code, seq: nextSeq, cursorAt: now() });
      return { ok: true, code: r.code, seq: nextSeq };
    });
  }

  async function check(code, ip) {
    const c = await checkRaw(isPg ? db : null, code, ip);
    return { ok: c.ok, ...(c.code ? { code: c.code } : {}), ...(c.form ? { form: c.form } : {}) };
  }

  async function submit(code, ip, answers, lang, locInfo) {
    const info = typeof locInfo === "string" ? { loc: locInfo, lat: null, lon: null, source: "" } : (locInfo || {});
    const loc = typeof info.loc === "string" ? info.loc.trim().slice(0, 200) : "";
    const lat = Number.isFinite(info.lat) ? info.lat : null;
    const lon = Number.isFinite(info.lon) ? info.lon : null;
    const locSource = typeof info.source === "string" ? info.source.trim().slice(0, 20) : "";
    if (!isPg) {
      const c = await checkRaw(null, code, ip);
      if (!c.ok) return c;
      const v = validateAnswers(st.form, answers);
      if (v.error) return { ok: false, code: "INVALID", field: v.error };
      const key = keyOf(c.ipH, code);
      if (!c.multi) (st.submits[key] = st.submits[key] || []).push(now());
      const l = st.form.langs.some(x => x.code === lang) ? lang : "en";
      st.responses.push({ id: crypto.randomBytes(6).toString("hex"), at: new Date().toISOString(), ref: fileRefOf(code).code, lang: l, answers: v.clean, loc, lat, lon, locSource });
      saveFileState();
      return { ok: true };
    }

    return db.withTx(async (client) => {
      const ipH = H(normIp(ip));
      const key = keyOf(ipH, code);
      // Serialize concurrent submissions from the same device key inside this transaction.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);

      const c = await checkRaw(client, code, ip);
      if (!c.ok) return { ok: false, code: c.code };

      const v = validateAnswers(c.form, answers);
      if (v.error) return { ok: false, code: "INVALID", field: v.error };

      if (windowMs) {
        await client.query("DELETE FROM survey_ip_limits WHERE created_at <= $1", [now() - windowMs]);
      }
      if (!c.multi) {
        await client.query("INSERT INTO survey_ip_limits (limit_key, created_at) VALUES ($1, $2)", [key, now()]);
      }

      const id = crypto.randomBytes(6).toString("hex");
      const l = c.form.langs.some(x => x.code === lang) ? lang : "en";
      const refCode = code || "direct";
      await client.query(
        "INSERT INTO survey_responses (id, submitted_at, ref_code, lang, answers, location, lat, lon, loc_source) VALUES ($1, NOW(), $2, $3, $4::jsonb, $5, $6, $7, $8)",
        [id, refCode, l, JSON.stringify(v.clean), loc, lat, lon, locSource]
      );
      return { ok: true };
    });
  }

  async function getForm() {
    return isPg ? pgGetConfig(db, "form", DEFAULT_FORM) : st.form;
  }

  async function setForm(f) {
    const e = validateForm(f);
    if (e) return { ok: false, error: e };
    if (isPg) {
      await pgSetConfig(db, "form", f);
    } else {
      st.form = f;
      saveFileState();
    }
    return { ok: true };
  }

  async function resetForm() {
    if (isPg) {
      await pgSetConfig(db, "form", DEFAULT_FORM);
    } else {
      st.form = DEFAULT_FORM;
      saveFileState();
    }
  }

  async function getReferrals() {
    return isPg ? pgGetReferrals(db) : st.referrals;
  }

  async function setReferrals(list) {
    const e = validateRefs(list);
    if (e) return { ok: false, error: e };
    const clean = list.map(r => ({ code: r.code, name: r.name.trim(), active: r.active !== false, multi: Boolean(r.multi) }));
    if (isPg) {
      await db.withTx((client) => pgSaveReferrals(client, clean));
    } else {
      st.referrals = clean;
      saveFileState();
    }
    return { ok: true };
  }

  async function responsesFor(codes, includeLocation = false) {
    if (!isPg) {
      const list = codes === null ? st.responses : st.responses.filter(r => codes.includes(r.ref));
      return list.map(r => (includeLocation
        ? { id: r.id, at: r.at, ref: r.ref, lang: r.lang, answers: r.answers, loc: r.loc || "", lat: Number.isFinite(r.lat) ? r.lat : null, lon: Number.isFinite(r.lon) ? r.lon : null, locSource: r.locSource || "" }
        : { id: r.id, at: r.at, ref: r.ref, lang: r.lang, answers: r.answers }));
    }
    if (Array.isArray(codes) && !codes.length) return [];
    const { rows } = codes === null
      ? await db.query("SELECT id, submitted_at, ref_code, lang, answers, location, lat, lon, loc_source FROM survey_responses ORDER BY seq_id ASC")
      : await db.query("SELECT id, submitted_at, ref_code, lang, answers, location, lat, lon, loc_source FROM survey_responses WHERE ref_code = ANY($1::text[]) ORDER BY seq_id ASC", [codes]);
    return rows.map(r => ({
      id: r.id,
      at: r.submitted_at instanceof Date ? r.submitted_at.toISOString() : String(r.submitted_at),
      ref: r.ref_code,
      lang: r.lang,
      answers: r.answers,
      ...(includeLocation ? { loc: r.location || "", lat: r.lat !== null && r.lat !== undefined ? Number(r.lat) : null, lon: r.lon !== null && r.lon !== undefined ? Number(r.lon) : null, locSource: r.loc_source || "" } : {}),
    }));
  }

  async function findByEmail(email) {
    const em = String(email || "").trim().toLowerCase();
    if (!isPg) return st.users.find(u => u.email === em) || null;
    const { rows } = await db.query("SELECT * FROM survey_users WHERE email = $1", [em]);
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async function getUser(id) {
    if (!isPg) return st.users.find(u => u.id === id) || null;
    const { rows } = await db.query("SELECT * FROM survey_users WHERE id = $1", [id]);
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async function usersPublic() {
    const referrals = await getReferrals();
    if (!isPg) return st.users.map(u => publicUser(u, referrals));
    const { rows } = await db.query("SELECT * FROM survey_users ORDER BY created_at ASC");
    return rows.map(r => publicUser(mapUserRow(r), referrals));
  }

  async function addUser({ email, name, hash, qrs }) {
    email = String(email || "").trim().toLowerCase();
    const isEmail = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email);
    const isUsername = /^[a-z0-9][a-z0-9._-]{2,63}$/.test(email);
    if (!isEmail && !isUsername) return { ok: false, error: "Enter a valid username (min. 3 letters/numbers) or email address" };
    const referrals = await getReferrals();
    const e = checkUserFields(name, qrs, referrals);
    if (e) return { ok: false, error: e };

    if (!isPg) {
      if (st.users.some(u => u.email === email)) return { ok: false, error: "That username or email already has a login" };
      const u = { id: crypto.randomBytes(8).toString("hex"), email, name: name.trim(), hash, qrs: [...new Set(qrs)], active: true, createdAt: new Date().toISOString() };
      st.users.push(u);
      saveFileState();
      return { ok: true, id: u.id };
    }

    const id = crypto.randomBytes(8).toString("hex");
    try {
      await db.query(
        "INSERT INTO survey_users (id, email, name, hash, qrs, active) VALUES ($1, $2, $3, $4, $5::jsonb, TRUE)",
        [id, email, name.trim(), hash, JSON.stringify([...new Set(qrs)])]
      );
      return { ok: true, id };
    } catch (err) {
      if (err.code === "23505") return { ok: false, error: "That username or email already has a login" };
      throw err;
    }
  }

  async function updateUser(id, patch) {
    const referrals = await getReferrals();
    if (!isPg) {
      const u = st.users.find(x => x.id === id);
      if (!u) return { ok: false, error: "Not found" };
      const name = patch.name === undefined ? u.name : patch.name;
      const qrs = patch.qrs === undefined ? u.qrs : patch.qrs;
      const e = checkUserFields(name, qrs, referrals);
      if (e) return { ok: false, error: e };
      u.name = name.trim();
      u.qrs = [...new Set(qrs)];
      if (patch.active !== undefined) u.active = !!patch.active;
      if (patch.hash) u.hash = patch.hash;
      saveFileState();
      return { ok: true };
    }

    const existing = await getUser(id);
    if (!existing) return { ok: false, error: "Not found" };
    const name = patch.name === undefined ? existing.name : patch.name;
    const qrs = patch.qrs === undefined ? existing.qrs : patch.qrs;
    const e = checkUserFields(name, qrs, referrals);
    if (e) return { ok: false, error: e };
    const active = patch.active === undefined ? existing.active : !!patch.active;
    const hash = patch.hash || existing.hash;
    await db.query(
      "UPDATE survey_users SET name = $1, qrs = $2::jsonb, active = $3, hash = $4 WHERE id = $5",
      [name.trim(), JSON.stringify([...new Set(qrs)]), active, hash, id]
    );
    return { ok: true };
  }

  async function deleteUser(id) {
    if (!isPg) {
      const n = st.users.length;
      st.users = st.users.filter(u => u.id !== id);
      saveFileState();
      return { ok: st.users.length < n };
    }
    const res = await db.query("DELETE FROM survey_users WHERE id = $1", [id]);
    return { ok: res.rowCount > 0 };
  }

  async function counts() {
    if (!isPg) {
      const c = {};
      for (const r of st.responses) c[r.ref] = (c[r.ref] || 0) + 1;
      return c;
    }
    const { rows } = await db.query("SELECT ref_code, COUNT(*)::int AS cnt FROM survey_responses GROUP BY ref_code");
    const c = {};
    for (const r of rows) c[r.ref_code] = r.cnt;
    return c;
  }

  async function resetLimits() {
    if (isPg) {
      await db.query("DELETE FROM survey_ip_limits");
    } else {
      st.submits = {};
      saveFileState();
    }
  }

  return {
    init,
    check,
    submit,
    current,
    setCurrent,
    getForm,
    setForm,
    resetForm,
    getReferrals,
    setReferrals,
    responses: () => responsesFor(null),
    responsesFor,
    findByEmail,
    getUser,
    usersPublic,
    addUser,
    updateUser,
    deleteUser,
    counts,
    resetLimits,
  };
}

module.exports = { createSurvey, normIp, DEFAULT_FORM, DEFAULT_REFS, validateForm, validateRefs };
