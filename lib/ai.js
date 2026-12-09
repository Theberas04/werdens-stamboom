'use strict';
/*
 * AI-laag: één dunne client op OpenRouter, zonder npm-afhankelijkheid.
 *
 * De sleutel komt uit OPENROUTER_API_KEY of uit Beheer → AI (instellingen).
 * Alles wat deze module kost, wordt gemeten: tokens en kosten komen uit het
 * antwoord van OpenRouter zelf (`usage.include`), zodat het logboek de waarheid
 * toont in plaats van een schatting.
 */
const EIND = 'https://openrouter.ai/api/v1/chat/completions';
const MODELLEN = {
  standaard: 'google/gemini-3.8-flash',   // sterk op lezen van akten en NL/Duits, betaalbaar
  zuinig: 'google/gemini-3.5-flash-lite',
  diep: 'anthropic/claude-sonnet-4.5',
};

let client = null;            // tests zetten hier een nep-client neer
let sleutelFn = () => process.env.OPENROUTER_API_KEY || '';
let modelFn = () => MODELLEN.standaard;
let laatsteVerzoek = 0;
const MIN_MS = 1200;

/** Alleen voor tests / de server: waar komt de sleutel vandaan. */
function stelSleutel(fn) { sleutelFn = fn; }
/** De server kiest het model uit Beheer → AI. */
function stelModel(fn) { modelFn = fn; }
/** Alleen voor tests: vervang de netwerklaag. */
function stelClient(fn) { client = fn; }

function sleutel() {
  try { return String(sleutelFn() || '').trim(); } catch { return ''; }
}

function aan() {
  return Boolean(client) || sleutel().length >= 20;
}

function wacht(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** Pakt het eerste JSON-object uit een antwoord, ook als er tekst omheen staat. */
function leesJson(tekst) {
  let t = String(tekst || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const van = t.indexOf('{');
  const tot = t.lastIndexOf('}');
  if (van === -1 || tot <= van) throw new Error('Het AI-antwoord bevatte geen JSON.');
  return JSON.parse(t.slice(van, tot + 1));
}

class AiFout extends Error {
  constructor(boodschap, code) {
    super(boodschap);
    this.code = code || 'ai-fout';
  }
}

/**
 * Eén vraag aan het model.
 * Geeft { tekst, data, gebruik: { in, uit, kosten, model } } terug.
 */
async function vraag({
  systeem = '', gebruiker = '', json = false, maxTokens = 1200,
  model: gekozenModel = null, temperatuur = 0.2, reasoning = { effort: 'low' }, fetchImpl = null,
}) {
  if (!gebruiker) throw new AiFout('Lege vraag.', 'leeg');
  const model = gekozenModel || modelFn() || MODELLEN.standaard;
  const f = client || fetchImpl || globalThis.fetch;
  if (!f) throw new AiFout('Geen netwerklaag beschikbaar.', 'netwerk');

  const sinds = Date.now() - laatsteVerzoek;
  if (sinds < MIN_MS) await wacht(MIN_MS - sinds);
  laatsteVerzoek = Date.now();

  const berichten = [];
  if (systeem) berichten.push({ role: 'system', content: systeem });
  berichten.push({ role: 'user', content: gebruiker });

  const lichaam = {
    model,
    messages: berichten,
    temperature: temperatuur,
    max_tokens: maxTokens,
    usage: { include: true },
  };
  if (json) lichaam.response_format = { type: 'json_object' };
  // Moderne modellen denken standaard veel na; voor uitlezen en plannen is dat
  // weggegooid geld en het vreet het tokenbudget op — het antwoord werd er
  // afgekapt. Daarom laag, tenzij de aanroeper iets anders wil.
  if (reasoning) lichaam.reasoning = reasoning;

  let antwoord;
  try {
    antwoord = await f(EIND, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${sleutel()}`,
        'http-referer': 'https://github.com/Theberas04/werdens-stamboom',
        'x-title': 'Werdens Stamboom',
      },
      body: JSON.stringify(lichaam),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new AiFout('De AI was niet bereikbaar. Probeer het zo opnieuw.', 'onbereikbaar');
  }

  if (!antwoord.ok) {
    const code = antwoord.status;
    const tekst = await antwoord.text().catch(() => '');
    if (code === 401 || code === 403) throw new AiFout('De OpenRouter-sleutel klopt niet of is ingetrokken.', 'sleutel');
    if (code === 402) throw new AiFout('Het OpenRouter-tegoed is op. Vul bij en probeer opnieuw.', 'tegoed');
    if (code === 429) throw new AiFout('OpenRouter is even vol. Probeer het over een minuut.', 'druk');
    throw new AiFout(`De AI gaf een fout (${code})${tekst ? ': ' + tekst.slice(0, 160) : ''}.`, 'bron');
  }

  const uit = await antwoord.json();
  const inhoud = (uit.choices && uit.choices[0] && uit.choices[0].message && uit.choices[0].message.content) || '';
  const g = uit.usage || {};
  const gebruik = {
    in: Number(g.prompt_tokens) || 0,
    uit: Number(g.completion_tokens) || 0,
    kosten: Number(g.cost) || 0,
    model: (uit.model || model),
  };
  if (!String(inhoud).trim()) throw new AiFout('Het model gaf een leeg antwoord.', 'leeg');

  let data = null;
  if (json) {
    try { data = leesJson(inhoud); } catch (e) {
      const afgekapt = (uit.choices && uit.choices[0] && uit.choices[0].finish_reason) === 'length';
      throw new AiFout(afgekapt
        ? 'Het AI-antwoord was te lang en is afgekapt. Probeer het opnieuw of kies een ander model.'
        : 'Het AI-antwoord was geen bruikbare JSON.', afgekapt ? 'afgekapt' : 'json');
    }
  }
  return { tekst: String(inhoud), data, gebruik };
}

module.exports = { vraag, leesJson, aan, sleutel, stelClient, stelSleutel, stelModel, AiFout, MODELLEN, EIND };