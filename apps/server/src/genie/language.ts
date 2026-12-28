const commands: [RegExp, string][] = [
  [/^(?:haan|ha|han|yes)?\s*,?\s*order place (?:karo|kar do)$/, "approve order"],
  [/^(?:haan|ha|han)?\s*,?\s*cancel confirm karo$/, "approve cancellation"],
  [/^(?:nahi|nahin|na)(?:,? (?:cancel kar do|cancel karo|rehne do))?$/, "no"],
  [/^(?:mera |mera wala )?usual(?: order)? (?:kar do|karo)$/, "order my usual"],
  [/^(?:mera )?order (?:kahan?|kidhar)(?: tak)? (?:pahuncha|pahucha|hai)$/, "track my order"],
  [/^(?:mera )?cart dikhao$/, "view cart"],
  [/^(?:mera )?order cancel (?:kar do|karo)$/, "cancel my order"],
  [/^(?:bill|preview|order) dikhao$/, "preview order"],
  [/^(?:ek|1) aur (?:add karo|kar do|do)$/, "add another one"],
  [/^(?:thoda |aur |isse )?(?:sasta|sasti)(?: dikhao| wala)?$/, "find something cheaper"],
  [/^(?:isse |thoda )?kam (?:spicy|teekha)(?: dikhao)?$/, "something less spicy"],
  [/^(?:abhi )?kya khau[n]?$/, "what should I eat now"],
];
const allergy = "tree[ _-]?nuts?|peanuts?|moongfali|gluten|milk|dairy|soy|eggs?|shellfish";
// Common hi-IN dictation tokens. Unknown words are left in the query.
const speech: Record<string,string> = {
  "हेलो":"hello","नमस्ते":"namaste","पनीर":"paneer","बटर":"butter","मसाला":"masala","चिकन":"chicken",
  "खाना":"khana","ज़्यादा":"zyada","ज्यादा":"zyada","अधिक":"zyada","मत":"mat","ना":"na","सौ":"sau",
  "पाँच":"paanch","पांच":"paanch","चार":"char","रुपए":"rupees","रूपये":"rupees","तीखी":"teekha",
  "दूध":"milk","अंडा":"egg","सोया":"soy","ग्लूटेन":"gluten","जैन":"jain","मिर्च":"mirch",
  "भाई":"bhai","मुझे":"mujhe","कुछ":"kuch","वेज":"veg","शाकाहारी":"vegetarian","तीखा":"teekha",
  "स्पाइसी":"spicy","दिखाओ":"dikhao","के":"ke","अंदर":"andar","रुपये":"rupees","मूंगफली":"moongfali",
  "नहीं":"nahi","चाहिए":"chahiye","से":"se","एलर्जी":"allergy","है":"hai","पहला":"pehla",
  "वाला":"wala","दूसरा":"dusra","तीसरा":"teesra","ऐड":"add","करो":"karo","कर":"kar","दो":"do",
  "तीन":"teen","एक":"ek","ऑर्डर":"order","प्लेस":"place","हाँ":"haan","हां":"haan","मेरा":"mera",
  "सस्ता":"sasta","थोड़ा":"thoda","कम":"kam","कहां":"kaha","कहाँ":"kaha","तक":"tak","पहुंचा":"pahucha",
  "और":"aur","बिना":"bina","प्याज":"pyaz","लहसुन":"lahsun","का":"ka","अभी":"abhi","क्या":"kya",
  "खाऊं":"khau","बिरयानी":"biryani","डोसा":"dosa","नाश्ता":"nashta","मिनट":"minute","में":"mein",
};
export function normalize(raw: string, previous = false) {
  raw = raw.replace(/[०-९]/g, n => String(n.charCodeAt(0)-2406)).replace(/[\u0900-\u0963]+/g, word => speech[word] ?? word)
    .replace(/।$/,"");
  const value = raw.normalize("NFKC").trim().toLowerCase().replace(/[.!?]+$/, "").trim();
  const hi = /\b(kuchh+|kucch+|kch|zyada|jyada|sau|nhi|add kar do)\b/.test(value) || /[\u0900-\u097f]/.test(value) || /\b(bhai|mujhe|kuch|dikhao|batao|karo|chahiye|nahi|nahin|mat|wala|wali|waala|pehla|dusra|doosra|teesra|mera|haan|han|ha|andar|isse|sasta|thoda|bina|aur|nashta|khau[n]?|teekha|jaldi|kar do|ka hai)\b/.test(value);
  const hinglish = hi || (previous && /^(yes|no|confirm|checkout|[123]|add the \w+ one|preview order|view cart|track my order)$/.test(value));
  const result = (message: string, ambiguous = false) => ({ message, hinglish, ambiguous });
  if (/^(?:haan|han|ha|haan ji|hmm|okay|ok|maybe|sure|yes\?|yes but\b.*|haan .*(?:nahi|mat)\b.*)$/.test(value)
      || /^(?:yes|confirm|haan|ha|han|order place|cancel confirm|place the order|go ahead).*\?$/.test(raw.trim().toLowerCase()))
    return result("", true);
  if (!hi) return result(raw);
  for (const [re, mapped] of commands) if (re.test(value)) return result(mapped);
  const quantity = /^(?:actually |isko |quantity )?(ek|do|teen|char|chaar|paanch|\d{1,3}) kar do$/.exec(value);
  if (quantity) return result("make it " + (Number(quantity[1]) || ({ ek:1, do:2, teen:3, char:4, chaar:4, paanch:5 } as Record<string,number>)[quantity[1]]));
  const pick = /^(pehla|pehli|dusra|doosra|teesra|first|second|third) (?:wala|waala|wali) (add|remove|hata) (?:kar do|karo|do)$/.exec(value);
  if (pick) return result((pick[2] === "add" ? "add the " : "remove the ") +
    (/^(pehl|first)/.test(pick[1]) ? "first" : /^(teesra|third)/.test(pick[1]) ? "third" : "second") + " one");
  // Strip conversational filler only in discovery, never to manufacture consent.
  const counts: Record<string,number> = {ek:1,do:2,teen:3,char:4,chaar:4,paanch:5};
  const text = value
    .replace(/^(?:(?:hello|hi|hey|namaste|hii+)[,!\s]+)+/,"")
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine) hundred(?= (?:rupees|ke andar|se (?:zyada|kam)|tak))/g,
      (_,n)=>String(100*"zero one two three four five six seven eight nine".split(" ").indexOf(n)))
    .replace(/\b(?:kuchh+|kucch+|kch)\b/g,"kuch")
    .replace(/\bnhi\b/g,"nahi")
    .replace(/\b(ek|do|teen|char|chaar|paanch) sau\b/g,(_,n)=>String(counts[n]*100))
    .replace(/(?:₹\s*)?(\d+)\s*(?:rupay|rupees|rs)?\s*se (?:zyada|jyada|zyaada) (?:nahi|nahin)(?: hona)?(?: chahiye)?\b/g,"under $1")
    .replace(/^(ek|do|teen|char|chaar|paanch|\d{1,2}) (.+?) add (?:karo|kar do)$/,(_,n,d)=>d+" for "+(counts[n]??n))
    .replace(/bina (?:pyaaz|pyaz|onion) (?:aur|and) (?:lehsun|lahsun|garlic)(?: ka)?/g, "jain")
    .replace(new RegExp("\\b("+allergy+") (?:aur|and) ("+allergy+") (?:se allergy(?: hai)?|nahin?(?: chahiye)?)\\b","g"),"without $1 and $2")
    .replace(new RegExp("\\b(" + allergy + ") (?:se allergy(?: hai)?|nahi(?: chahiye)?|nahin(?: chahiye)?)\\b","g"), "without $1")
    .replace(new RegExp("\\bbina (" + allergy + ")\\b","g"), "without $1")
    .replace(/\bmoongfali\b/g, "peanut").replace(/\bmilk\b/g, "dairy")
    .replace(/(\d+)\s*(?:minute|min|minutes|mins)\s*(?:ke andar|mein|me)\b/g,"within $1 minutes")
    .replace(/(?:₹\s*)?(\d+)\s*(?:rupay|rupees|rs)?\s*(?:ke andar|se kam|tak)\b/g,"under $1")
    .replace(/\bdo (?:logo|logon) ke liye\b/g,"for two")
    .replace(/\b(?:teekha|tikha)\b/g,"spicy").replace(/\bnashta\b/g,"breakfast")
    .replace(/\b(?:bhai|mujhe|kuch|dikhao|batao|chahiye|khana|ke liye|please)\b/g," ")
    .replace(/\s+/g," ").trim();
  // A greeting or removed filler must never convert a question into a checkout command.
  if (text !== value && /^(?:yes|confirm|approve|place|go ahead|cancel|order place)\b/.test(text))
    return result("",true);
  return result(text);
}
