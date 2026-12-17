// A fake Redokun API, used when the Worker has no REDOKUN_API_KEY.
// It answers with the same shapes and statuses as the real API, on a short timer,
// so the demo can run with no account. State lives in the isolate and resets on restart.

const INDEXING_MS = 2_000;
const PRE_TRANSLATION_MS = 5_000;
const GENERATION_MS = 4_000;
const FILE_STORAGE_MS = 1_500;

const LANGUAGE_NAMES = { en: 'English', fr: 'French', de: 'German', it: 'Italian', es: 'Spanish' };

// Translations of the sample page, so the mock looks real. Other text gets a [FR] prefix.
const DICTIONARY = {
  fr: {
    'Trail Runner X': 'Trail Runner X',
    'The lightest trail shoe we have ever made.': 'La chaussure de trail la plus légère que nous ayons jamais fabriquée.',
    'Built for long days on rough ground, the Trail Runner X weighs just 240 grams and grips wet rock like dry pavement.':
      'Conçue pour les longues journées en terrain accidenté, la Trail Runner X ne pèse que 240 grammes et adhère à la roche mouillée comme à un trottoir sec.',
    'Recycled mesh upper': 'Tige en mesh recyclé',
    'Outsole with 5 mm lugs': 'Semelle avec crampons de 5 mm',
    'Free returns within 30 days': 'Retours gratuits sous 30 jours',
    'Buy now': 'Acheter maintenant',
  },
  de: {
    'Trail Runner X': 'Trail Runner X',
    'The lightest trail shoe we have ever made.': 'Der leichteste Trailschuh, den wir je gebaut haben.',
    'Built for long days on rough ground, the Trail Runner X weighs just 240 grams and grips wet rock like dry pavement.':
      'Gebaut für lange Tage auf rauem Gelände: Der Trail Runner X wiegt nur 240 Gramm und greift auf nassem Fels wie auf trockenem Asphalt.',
    'Recycled mesh upper': 'Obermaterial aus recyceltem Mesh',
    'Outsole with 5 mm lugs': 'Laufsohle mit 5-mm-Stollen',
    'Free returns within 30 days': 'Kostenlose Rücksendung innerhalb von 30 Tagen',
    'Buy now': 'Jetzt kaufen',
  },
};

const documents = new Map();
let nextDocumentId = 981;

export async function handleMockApi(request, url) {
  const [, , documentId, , code, action] = url.pathname.split('/').filter(Boolean);
  const now = Date.now();

  if (request.method === 'POST' && !documentId) {
    return uploadDocument(request, url, now);
  }

  const doc = documents.get(Number(documentId));
  if (!doc) {
    return error(404, 'The document does not exist');
  }

  if (!url.pathname.includes('/translations')) {
    return Response.json(documentView(doc, url, now));
  }

  if (!code) {
    return request.method === 'POST' ? launchPreTranslation(request, doc, url, now) : translationsResponse(doc, url, now);
  }

  const translation = doc.translations[code.toLowerCase()];
  if (!translation) {
    return error(404, `The document is not translated into ${code}`);
  }

  if (action === 'generate') {
    return generate(doc, code.toLowerCase(), url, now);
  }

  if (action === 'download') {
    return download(doc, code.toLowerCase(), url, now);
  }

  return Response.json(translationView(doc, code.toLowerCase(), url, now));
}

export function handleMockFile(url) {
  const target = new URL(url.searchParams.get('url') ?? '', url.origin);
  const [, documentId, code] = target.pathname.split('/').filter(Boolean);
  const doc = documents.get(Number(documentId));
  if (!doc || !doc.translations[code]) {
    return error(404, 'The file does not exist');
  }

  return Response.json(translateValue(doc.source, code));
}

async function uploadDocument(request, url, now) {
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) {
    return error(400, 'The file part is missing');
  }

  let targetLanguages;
  try {
    targetLanguages = JSON.parse(form.get('targetLanguages') ?? '');
  } catch {
    return error(400, 'targetLanguages must be a JSON array');
  }

  const id = nextDocumentId++;
  const doc = {
    id,
    filename: file.name,
    source: JSON.parse(await file.text()),
    sourceLanguage: String(form.get('sourceLanguage') ?? 'en'),
    createdAt: now,
    translations: Object.fromEntries(
      targetLanguages.map(({ code }) => [code.toLowerCase(), { preTranslatedAt: null, confirmed: false, generatedAt: null }]),
    ),
  };
  documents.set(id, doc);

  return Response.json(documentView(doc, url, now), { status: 201, headers: { Location: `${url.origin}/v1/documents/${id}` } });
}

function launchPreTranslation(request, doc, url, now) {
  if (documentStatus(doc, now) !== 'INDEXED') {
    return error(409, 'The document is not indexed yet');
  }

  return request.json().then((body) => {
    for (const { code } of body.languages ?? []) {
      const translation = doc.translations[code.toLowerCase()];
      if (!translation) {
        return error(400, `The document is not translated into ${code}`);
      }
      translation.preTranslatedAt = now;
    }

    return translationsResponse(doc, url, now, 202);
  });
}

function generate(doc, code, url, now) {
  const translation = doc.translations[code];
  const status = translationStatus(doc, code, now);
  if (status === 'CREATED' && url.searchParams.get('confirm') === 'true') {
    translation.confirmed = true;
  } else if (status !== 'CONFIRMED') {
    return error(409, `The translation is ${status}: confirm it first, or call with confirm=true`);
  }
  translation.generatedAt = now;

  return Response.json(translationView(doc, code, url, now), { status: 202 });
}

function download(doc, code, url, now) {
  const translation = doc.translations[code];
  if (translationStatus(doc, code, now) !== 'GENERATED' || now - translation.generatedAt < GENERATION_MS + FILE_STORAGE_MS) {
    return error(409, 'The translated file is not stored yet');
  }

  const baseName = doc.filename.replace(/\.[^.]+$/, '');

  return Response.json({
    url: `${url.origin}/mock-s3/${doc.id}/${code}/${baseName}-${code}.json?X-Amz-Expires=900&X-Amz-Signature=mock`,
    expiresAt: new Date(now + 15 * 60_000).toISOString(),
    filename: `${baseName}-${LANGUAGE_NAMES[code] ?? code}.json`,
    links: [{ rel: 'self', href: `${url.origin}/v1/documents/${doc.id}/translations/${code}/download` }],
  });
}

function documentStatus(doc, now) {
  return now - doc.createdAt < INDEXING_MS ? 'UPLOADED' : 'INDEXED';
}

function translationStatus(doc, code, now) {
  const translation = doc.translations[code];
  if (translation.generatedAt) {
    return now - translation.generatedAt < GENERATION_MS ? 'GENERATING' : 'GENERATED';
  }
  if (translation.preTranslatedAt && now - translation.preTranslatedAt < PRE_TRANSLATION_MS) {
    return 'PRE_TRANSLATING';
  }

  return translation.confirmed ? 'CONFIRMED' : 'CREATED';
}

function documentView(doc, url, now) {
  const status = documentStatus(doc, now);

  return {
    id: doc.id,
    filename: doc.filename,
    fileType: 'JSON',
    wordCount: status === 'INDEXED' ? countWords(doc.source) : null,
    revision: 1,
    status,
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: null,
    language: { name: LANGUAGE_NAMES[doc.sourceLanguage] ?? doc.sourceLanguage, code: doc.sourceLanguage },
    links: [{ rel: 'self', href: `${url.origin}/v1/documents/${doc.id}` }],
  };
}

function translationsResponse(doc, url, now, status = 200) {
  return Response.json(
    { translations: Object.keys(doc.translations).map((code) => translationView(doc, code, url, now)) },
    { status },
  );
}

function translationView(doc, code, url, now) {
  const translation = doc.translations[code];
  const totalSegments = countSegments(doc.source);
  let translatedSegments = 0;
  if (translation.preTranslatedAt) {
    const share = Math.min(1, (now - translation.preTranslatedAt) / PRE_TRANSLATION_MS);
    translatedSegments = Math.round(totalSegments * share);
  }
  const confirmedSegments = translatedSegments;

  return {
    id: doc.id * 10 + Object.keys(doc.translations).indexOf(code),
    language: { name: LANGUAGE_NAMES[code] ?? code, code },
    status: translationStatus(doc, code, now),
    progress: {
      totalSegments,
      translatedSegments,
      confirmedSegments,
      draftSegments: 0,
      completedPercentage: totalSegments ? Math.round((confirmedSegments / totalSegments) * 10_000) / 100 : 0,
    },
    translators: [],
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(now).toISOString(),
    links: [{ rel: 'self', href: `${url.origin}/v1/documents/${doc.id}/translations/${code}` }],
  };
}

function translateValue(value, code) {
  if (typeof value === 'string') {
    return DICTIONARY[code]?.[value] ?? `[${code.toUpperCase()}] ${value}`;
  }
  if (Array.isArray(value)) {
    return value.map((item) => translateValue(item, code));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translateValue(item, code)]));
  }

  return value;
}

function strings(value) {
  if (typeof value === 'string') {
    return [value];
  }

  return Object.values(value ?? {}).flatMap(strings);
}

function countSegments(source) {
  return strings(source).length;
}

function countWords(source) {
  return strings(source).join(' ').split(/\s+/).filter(Boolean).length;
}

function error(status, message) {
  return Response.json({ status: 'error', error: message }, { status });
}
