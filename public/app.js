const LANGUAGES = [
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
];
const PAGE_SLUG = 'trail-runner-x';
const STORAGE_KEY = 'redokun-api-demo';
const DOWNLOAD_RETRY_MS = 3_000;

const SAMPLE_PAGE = {
  title: 'Trail Runner X',
  subtitle: 'The lightest trail shoe we have ever made.',
  body: 'Built for long days on rough ground, the Trail Runner X weighs just 240 grams and grips wet rock like dry pavement.',
  features: ['Recycled mesh upper', 'Outsole with 5 mm lugs', 'Free returns within 30 days'],
  cta: 'Buy now',
};

const FIELDS = [
  { key: 'title', label: 'Title' },
  { key: 'subtitle', label: 'Subtitle' },
  { key: 'body', label: 'Description', multiline: true },
  { key: 'features', label: 'Features (one per line)', multiline: true, list: true },
  { key: 'cta', label: 'Button text' },
];

let config = { mode: 'mock', apiBase: 'https://api.redokun.com' };
let pollIntervalMs = 10_000;
let store = loadStore();
let activeLanguage = 'en';
let running = false;
let releaseGate = null;
let flashFields = new Set();
let vars = {};

// ---------------------------------------------------------------------------
// The fake CMS. In the code snippets this is the `cms` object: your own system.
// ---------------------------------------------------------------------------

const cms = {
  getPage() {
    return structuredClone(store.pages.en);
  },
  updatePage(slug, code, page) {
    store.translations[code] = {
      page,
      sourceSnapshot: JSON.stringify(store.pages.en),
      updatedAt: new Date().toISOString(),
    };
    saveStore();
    flashFields = new Set(FIELDS.map((field) => `${code}:${field.key}`));
    activeLanguage = code;
    renderCms();
  },
};

function loadStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved?.pages?.en) {
      return saved;
    }
  } catch {
    // A broken saved state starts the demo again.
  }

  return { pages: { en: structuredClone(SAMPLE_PAGE) }, translations: {} };
}

function saveStore() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

function translationState(code) {
  const translation = store.translations[code];
  if (!translation) {
    return 'empty';
  }

  return translation.sourceSnapshot === JSON.stringify(store.pages.en) ? 'translated' : 'outdated';
}

// ---------------------------------------------------------------------------
// The steps. `js` and `curl` give the code shown next to each call; `run` makes the call.
// ---------------------------------------------------------------------------

const langList = () => LANGUAGES.map(({ code }) => `'${code}'`).join(', ');
const idOr = (fallback) => vars.documentId ?? fallback;

const steps = [
  {
    title: 'Setup',
    explain: 'Your server holds the Redokun API key. Never put it in browser code.',
    js: () => `// Runs on your server: Node 18+ or any runtime with fetch.
// Error handling is left out to keep the code short: check res.ok in real code.
const API = '${config.apiBase}';
const headers = { Authorization: \`Bearer \${process.env.REDOKUN_API_KEY}\` };
const LANGUAGES = [${langList()}];
const POLL_INTERVAL_MS = 10_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));`,
    curl: () => `export REDOKUN_API_KEY="your-api-key"
export API="${config.apiBase}"`,
  },
  {
    title: 'Send the page to Redokun',
    method: 'POST',
    path: () => '/v1/documents',
    explain: 'The CMS exports the page as JSON and uploads it. Redokun translates every text value and keeps the keys, so the file maps back to the same fields.',
    js: () => `const page = await cms.getPage('${PAGE_SLUG}', 'en');

const form = new FormData();
form.append('file', new Blob([JSON.stringify(page)], { type: 'application/json' }), '${PAGE_SLUG}.json');
form.append('sourceLanguage', 'en');
form.append('targetLanguages', JSON.stringify(
  LANGUAGES.map((code) => ({ code, translators: [] })),
));

const uploaded = await (await fetch(\`\${API}/v1/documents\`, { method: 'POST', headers, body: form })).json();
const documentId = uploaded.id;${vars.documentId ? ` // ${vars.documentId}` : ''}`,
    curl: () => `curl -X POST "$API/v1/documents" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY" \\
  -F "file=@${PAGE_SLUG}.json;type=application/json" \\
  -F "sourceLanguage=en" \\
  -F 'targetLanguages=${JSON.stringify(LANGUAGES.map(({ code }) => ({ code, translators: [] })))}'`,
    async run(step) {
      const form = new FormData();
      form.append('file', new Blob([JSON.stringify(cms.getPage(PAGE_SLUG, 'en'))], { type: 'application/json' }), `${PAGE_SLUG}.json`);
      form.append('sourceLanguage', 'en');
      form.append('targetLanguages', JSON.stringify(LANGUAGES.map(({ code }) => ({ code, translators: [] }))));
      const { data } = await api(step, 'POST', '/v1/documents', form);
      vars.documentId = data.id;
      step.note = `Document ${data.id} created`;
    },
  },
  {
    title: 'Wait until Redokun reads the file',
    method: 'GET',
    path: () => `/v1/documents/${idOr('{id}')}`,
    explain: 'Redokun splits the text into segments in the background. Check the status until it is INDEXED.',
    js: () => `let doc;
while (true) {
  doc = await (await fetch(\`\${API}/v1/documents/\${documentId}\`, { headers })).json();
  if (doc.status !== 'UPLOADED') break;
  await sleep(POLL_INTERVAL_MS);
}
if (doc.status !== 'INDEXED') throw new Error(\`Indexing failed: \${doc.status}\`);`,
    curl: () => `# Repeat every 10 seconds until "status" is "INDEXED"
curl "$API/v1/documents/${idOr('$DOCUMENT_ID')}" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY"`,
    async run(step) {
      for (let attempt = 1; ; attempt++) {
        const { data } = await api(step, 'GET', `/v1/documents/${vars.documentId}`);
        if (data.status === 'INDEXED') {
          step.note = `Indexed · ${data.wordCount} words`;
          return;
        }
        if (data.status !== 'UPLOADED') {
          throw new Error(`Indexing failed: ${data.status}`);
        }
        await waitAndCount(step, `Status ${data.status} · check ${attempt}`);
      }
    },
  },
  {
    title: 'Pre-translate: translation memory, then AI',
    method: 'POST',
    path: () => `/v1/documents/${idOr('{id}')}/translations`,
    explain: 'Redokun first reuses what your team already translated, then fills the rest with AI. When you send the page again after an edit, only the changed sentences need AI.',
    js: () => `await fetch(\`\${API}/v1/documents/\${documentId}/translations\`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    languages: LANGUAGES.map((code) => ({
      code,
      translationMemory: true,
      machineTranslation: true,
      machineTranslationVendor: 'DEEPL',
    })),
    useIdenticalMatches: true,
    identicalMatchesAsDraft: false,
    machineTranslationsAsDraft: false,
  }),
});`,
    curl: () => `curl -X POST "$API/v1/documents/${idOr('$DOCUMENT_ID')}/translations" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(preTranslationBody())}'`,
    async run(step) {
      await api(step, 'POST', `/v1/documents/${vars.documentId}/translations`, JSON.stringify(preTranslationBody()), 'application/json');
      step.note = 'Pre-translation started';
    },
  },
  {
    title: 'Wait for the pre-translation',
    method: 'GET',
    path: () => `/v1/documents/${idOr('{id}')}/translations`,
    explain: 'Each language shows PRE_TRANSLATING while it runs, and goes back to CREATED when it is done.',
    js: () => `while (true) {
  const { translations } = await (await fetch(\`\${API}/v1/documents/\${documentId}/translations\`, { headers })).json();
  if (translations.every((t) => t.status !== 'PRE_TRANSLATING')) break;
  await sleep(POLL_INTERVAL_MS);
}`,
    curl: () => `# Repeat every 10 seconds until no language is "PRE_TRANSLATING"
curl "$API/v1/documents/${idOr('$DOCUMENT_ID')}/translations" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY"`,
    async run(step) {
      for (let attempt = 1; ; attempt++) {
        const { data } = await api(step, 'GET', `/v1/documents/${vars.documentId}/translations`);
        const progress = data.translations
          .map((t) => `${t.language.code} ${Math.round(t.progress.completedPercentage)}%`)
          .join(' · ');
        vars.progress = data.translations
          .map((t) => `${languageName(t.language.code)} ${Math.round(t.progress.completedPercentage)}%`)
          .join(' · ');
        if (data.translations.every((t) => t.status !== 'PRE_TRANSLATING')) {
          step.note = progress;
          return;
        }
        await waitAndCount(step, `${progress} · check ${attempt}`);
      }
    },
  },
  {
    title: 'Generate the translated files',
    method: 'POST',
    path: () => `/v1/documents/${idOr('{id}')}/translations/{code}/generate?confirm=true`,
    explain: 'confirm=true confirms the translation and builds the file. A confirmed translation is locked: to change it, unlock it in Redokun. This step uses the words of your plan.',
    js: () => `for (const code of LANGUAGES) {
  await fetch(\`\${API}/v1/documents/\${documentId}/translations/\${code}/generate?confirm=true\`, {
    method: 'POST',
    headers,
  });
}`,
    curl: () => LANGUAGES.map(({ code }) => `curl -X POST "$API/v1/documents/${idOr('$DOCUMENT_ID')}/translations/${code}/generate?confirm=true" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY"`).join('\n\n'),
    async run(step) {
      for (const { code } of LANGUAGES) {
        await api(step, 'POST', `/v1/documents/${vars.documentId}/translations/${code}/generate?confirm=true`);
      }
      step.note = 'Generation started';
    },
  },
  {
    title: 'Wait for the files',
    method: 'GET',
    path: () => `/v1/documents/${idOr('{id}')}/translations/{code}`,
    explain: 'Each language shows GENERATING, then GENERATED when its file is ready.',
    js: () => `for (const code of LANGUAGES) {
  while (true) {
    const translation = await (await fetch(\`\${API}/v1/documents/\${documentId}/translations/\${code}\`, { headers })).json();
    if (translation.status === 'GENERATED') break;
    await sleep(POLL_INTERVAL_MS);
  }
}`,
    curl: () => `# Repeat every 10 seconds until "status" is "GENERATED"
${LANGUAGES.map(({ code }) => `curl "$API/v1/documents/${idOr('$DOCUMENT_ID')}/translations/${code}" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY"`).join('\n\n')}`,
    async run(step) {
      for (let attempt = 1; ; attempt++) {
        const statuses = [];
        for (const { code } of LANGUAGES) {
          const { data } = await api(step, 'GET', `/v1/documents/${vars.documentId}/translations/${code}`);
          statuses.push(`${code} ${data.status}`);
        }
        if (statuses.every((status) => status.endsWith(' GENERATED'))) {
          step.note = 'All files generated';
          return;
        }
        await waitAndCount(step, `${statuses.join(' · ')} · check ${attempt}`);
      }
    },
  },
  {
    title: 'Get the download links',
    method: 'GET',
    path: () => `/v1/documents/${idOr('{id}')}/translations/{code}/download`,
    explain: 'The answer is a signed link, valid for 15 minutes. Right after GENERATED the call can answer 409 for a few seconds: try again.',
    js: () => `const downloads = {};
for (const code of LANGUAGES) {
  let res;
  while ((res = await fetch(\`\${API}/v1/documents/\${documentId}/translations/\${code}/download\`, { headers })).status === 409) {
    await sleep(3_000);
  }
  downloads[code] = (await res.json()).url;
}`,
    curl: () => LANGUAGES.map(({ code }) => `curl "$API/v1/documents/${idOr('$DOCUMENT_ID')}/translations/${code}/download" \\
  -H "Authorization: Bearer $REDOKUN_API_KEY"`).join('\n\n'),
    async run(step) {
      vars.downloads = {};
      for (const { code } of LANGUAGES) {
        for (let attempt = 1; ; attempt++) {
          const { status, data } = await api(step, 'GET', `/v1/documents/${vars.documentId}/translations/${code}/download`, undefined, undefined, [409]);
          if (status !== 409) {
            vars.downloads[code] = data.url;
            break;
          }
          await waitAndCount(step, `${code}: file not stored yet · try ${attempt}`, DOWNLOAD_RETRY_MS);
        }
      }
      step.note = 'Links ready';
    },
  },
  {
    title: 'Update the pages in the CMS',
    method: 'GET',
    path: () => '{signed download URL}',
    explain: 'Download each file with no Authorization header. It has the same keys as the page you sent, so the CMS writes it field by field.',
    js: () => `for (const code of LANGUAGES) {
  const translatedPage = await (await fetch(downloads[code])).json();
  await cms.updatePage('${PAGE_SLUG}', code, translatedPage);
}`,
    curl: () => LANGUAGES.map(({ code }) => `curl -o ${PAGE_SLUG}-${code}.json "$DOWNLOAD_URL_${code.toUpperCase()}"`).join('\n'),
    async run(step) {
      for (const { code } of LANGUAGES) {
        // The browser cannot read the signed S3 link because of CORS, so the demo Worker
        // fetches it. Your server can call the link directly, as in the code on the right.
        const { data } = await api(step, 'GET', `/demo/file?url=${encodeURIComponent(vars.downloads[code])}`, undefined, undefined, [], `GET {signed URL} (${code})`);
        cms.updatePage(PAGE_SLUG, code, data);
      }
      step.note = `${LANGUAGES.map(({ name }) => name).join(' and ')} pages updated`;
    },
  },
];

function preTranslationBody() {
  return {
    languages: LANGUAGES.map(({ code }) => ({
      code,
      translationMemory: true,
      machineTranslation: true,
      machineTranslationVendor: 'DEEPL',
    })),
    useIdenticalMatches: true,
    identicalMatchesAsDraft: false,
    machineTranslationsAsDraft: false,
  };
}

for (const step of steps) {
  Object.assign(step, { status: step.run ? 'idle' : 'info', note: '', responses: [], tab: 'js', open: false });
}

// The same flow in plain words, for the progress bar of the CMS. `steps` are indexes in `steps`.
const STAGES = [
  {
    title: 'Send the page',
    steps: [1, 2],
    intro: 'Your CMS sends this page to Redokun on its own. Nobody exports or uploads a file.',
    running: 'Redokun receives the page and reads the text.',
    done: 'Page received.',
  },
  {
    title: 'Translate',
    steps: [3, 4],
    intro: 'Redokun reuses what your team already translated, and AI translates only the new text.',
    running: 'Translation memory first, then AI for the new sentences.',
    done: 'Translated.',
  },
  {
    title: 'Prepare the files',
    steps: [5, 6, 7],
    intro: 'Redokun builds the translated version of the page, with the same structure as the original.',
    running: 'Redokun builds the translated pages.',
    done: 'Files ready.',
  },
  {
    title: 'Update the pages',
    steps: [8],
    intro: 'Your CMS puts the translations in the right fields. Nobody copies and pastes.',
    running: 'The CMS writes the translations into the page.',
    done: 'Pages updated.',
  },
];

function languageName(code) {
  return LANGUAGES.find((language) => language.code === code)?.name ?? code;
}

// ---------------------------------------------------------------------------
// Running the flow
// ---------------------------------------------------------------------------

async function api(step, method, path, body, contentType, acceptedErrors = [], label = `${method} ${path}`) {
  const response = await fetch(path, {
    method,
    body,
    headers: contentType ? { 'Content-Type': contentType } : undefined,
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON: show the raw text.
  }

  step.responses = [{ label, status: response.status, data }, ...step.responses.filter((r) => r.label !== label)];
  renderStep(step);

  if (!response.ok && !acceptedErrors.includes(response.status)) {
    throw new Error(`${response.status} ${data?.error ?? response.statusText}`);
  }

  return { status: response.status, data };
}

async function waitAndCount(step, message, ms = pollIntervalMs) {
  for (let left = Math.ceil(ms / 1000); left > 0; left--) {
    step.note = `${message} · next in ${left}s`;
    renderStep(step);
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, ms)));
  }
}

// Step mode pauses before each stage of the progress bar, not before each call.
function gate(step) {
  const startsStage = STAGES.some((stage) => steps[stage.steps[0]] === step);
  if (!startsStage || !document.getElementById('step-mode').checked) {
    return Promise.resolve();
  }
  step.status = 'ready';
  step.note = 'Waiting for you';
  renderStep(step);

  return new Promise((resolve) => {
    releaseGate = resolve;
  });
}

async function runFlow() {
  running = true;
  vars = {};
  for (const step of steps) {
    Object.assign(step, { status: step.run ? 'idle' : 'info', note: '', responses: [], open: false });
  }
  renderAll();

  let current;
  try {
    for (const step of steps.filter((s) => s.run)) {
      current = step;
      await gate(step);
      releaseGate = null;
      step.status = 'running';
      step.note = 'Calling…';
      renderStep(step);
      await step.run(step);
      step.status = 'done';
      renderStep(step);
    }
  } catch (error) {
    current.status = 'error';
    current.note = error.message;
    current.open = true;
    renderStep(current);
  } finally {
    running = false;
    renderAll();
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

const TOKEN = /(\/\/.*$|#.*$)|(`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|\b(const|let|await|for|of|if|while|true|false|new|throw|break|return|async)\b|\b(\d[\d_]*)\b/gm;

function highlight(code, language) {
  let html = '';
  let last = 0;
  for (const match of code.matchAll(TOKEN)) {
    const [text, comment, string, keyword, number] = match;
    if (comment?.startsWith('#') && language !== 'curl') {
      continue;
    }
    if (comment?.startsWith('//') && language === 'curl') {
      continue;
    }
    html += escapeHtml(code.slice(last, match.index));
    const css = comment ? 'com' : string ? 'str' : keyword ? 'key' : number ? 'num' : '';
    html += `<span class="tok-${css}">${escapeHtml(text)}</span>`;
    last = match.index + text.length;
  }

  return html + escapeHtml(code.slice(last));
}

function renderAll() {
  renderCms();
  document.getElementById('steps').innerHTML = steps.map((step, index) => `<li id="step-${index}"></li>`).join('');
  steps.forEach(renderStep);
  const button = document.getElementById('translate');
  button.disabled = running;
  button.textContent = running ? 'Translating…' : 'Translate with Redokun';
  document.getElementById('reset').disabled = running;
}

function renderStep(step) {
  const index = steps.indexOf(step);
  const element = document.getElementById(`step-${index}`);
  if (!element) {
    return;
  }

  const statusText = {
    info: 'Before you start',
    idle: '',
    ready: 'Ready',
    running: 'Running',
    done: 'Done',
    error: 'Error',
  }[step.status];
  const code = step.tab === 'curl' ? step.curl() : step.js();
  const endpoint = step.method
    ? `<div class="endpoint"><span class="method ${step.method}">${step.method}</span>${escapeHtml(step.path())}</div>`
    : '';
  const runButton = step.status === 'ready'
    ? `<div class="step-run"><button class="button primary small" data-action="run" type="button">Run step ${index}</button></div>`
    : '';
  const responses = step.responses.map((response) => `
    <div><span class="http-status ${response.status < 400 ? 'ok' : 'err'}">${response.status}</span> ${escapeHtml(response.label)}</div>
    <pre>${escapeHtml(typeof response.data === 'string' ? response.data : JSON.stringify(response.data, null, 2))}</pre>`).join('');

  const statusChanged = !element.classList.contains(step.status);
  element.className = `step ${step.status}`;
  renderTracker();
  if (statusChanged && (step.status === 'running' || step.status === 'ready' || step.status === 'error')) {
    // Scroll only the side panel, never the CMS.
    document.getElementById('calls').scrollTo({ top: element.offsetTop - 90, behavior: 'smooth' });
  }
  element.innerHTML = `
    <div class="step-head">
      <div class="step-number">${index}</div>
      <div>
        <div class="step-title">${escapeHtml(step.title)}</div>
        ${endpoint}
      </div>
      <div class="step-status">${escapeHtml([statusText, step.note].filter(Boolean).join(' · '))}</div>
    </div>
    <div class="step-body">
      <p class="step-explain">${escapeHtml(step.explain)}</p>
      ${runButton}
      <div class="code">
        <div class="code-bar">
          <button class="code-tab ${step.tab === 'js' ? 'active' : ''}" data-action="tab" data-tab="js" type="button">JavaScript</button>
          <button class="code-tab ${step.tab === 'curl' ? 'active' : ''}" data-action="tab" data-tab="curl" type="button">curl</button>
          <button class="copy" data-action="copy" type="button">Copy</button>
        </div>
        <pre>${highlight(code, step.tab)}</pre>
      </div>
      ${step.responses.length ? `
        <details class="response" ${step.open ? 'open' : ''} data-action="toggle">
          <summary>Response${step.responses.length > 1 ? 's' : ''}</summary>
          ${responses}
        </details>` : ''}
    </div>`;
}

function renderCms() {
  const tabs = [{ code: 'en', name: 'English' }, ...LANGUAGES].map(({ code, name }) => {
    const state = code === 'en' ? 'source' : translationState(code);
    return `<button class="tab ${code === activeLanguage ? 'active' : ''}" data-language="${code}" type="button">
      <span class="dot ${state}"></span>${name}</button>`;
  });
  document.getElementById('tabs').innerHTML = tabs.join('');

  const editable = activeLanguage === 'en';
  const translation = store.translations[activeLanguage];
  const page = editable ? store.pages.en : translation?.page;
  let note = '';
  if (!editable) {
    const state = translationState(activeLanguage);
    note = {
      empty: '<div class="page-note empty">Not translated yet. Click “Translate with Redokun”.</div>',
      translated: `<div class="page-note translated">Updated by Redokun at ${new Date(translation?.updatedAt).toLocaleTimeString()}.</div>`,
      outdated: '<div class="page-note outdated">The English page changed after this translation. Translate again to update it.</div>',
    }[state];
  }

  const fields = page
    ? FIELDS.map((field) => {
      const value = field.list ? (page[field.key] ?? []).join('\n') : page[field.key] ?? '';
      const flash = flashFields.has(`${activeLanguage}:${field.key}`) ? 'changed' : '';
      const attributes = `data-field="${field.key}" class="${flash}" ${editable ? '' : 'readonly'}`;
      const input = field.multiline
        ? `<textarea ${attributes} rows="${field.list ? 3 : 3}">${escapeHtml(value)}</textarea>`
        : `<input ${attributes} value="${escapeHtml(value)}">`;
      return `<div class="field"><label>${field.label}</label>${input}</div>`;
    }).join('')
    : '';
  flashFields = new Set();

  document.getElementById('page').innerHTML = note + fields;
  renderPreview();
}

function renderPreview() {
  const translated = store.translations[activeLanguage]?.page;
  const page = activeLanguage === 'en' ? store.pages.en : translated;
  const browserBar = `<div class="browser-bar"><i></i><i></i><i></i>
    <div class="browser-url">acme-shop.com/${activeLanguage}/products/${PAGE_SLUG}</div></div>`;
  const element = document.getElementById('preview');
  if (!page) {
    element.innerHTML = `${browserBar}<div class="product-empty">This page does not exist in ${languageName(activeLanguage)} yet.</div>`;
    return;
  }

  element.innerHTML = `${browserBar}
    <div class="product-image">👟</div>
    <div class="product">
      <h2>${escapeHtml(page.title ?? '')}</h2>
      <p class="subtitle">${escapeHtml(page.subtitle ?? '')}</p>
      <p>${escapeHtml(page.body ?? '')}</p>
      <ul>${(page.features ?? []).map((feature) => `<li>${escapeHtml(feature)}</li>`).join('')}</ul>
      <span class="cta">${escapeHtml(page.cta ?? '')}</span>
    </div>`;
}

function renderTracker() {
  document.getElementById('tracker').innerHTML = STAGES.map((stage, index) => {
    const statuses = stage.steps.map((stepIndex) => steps[stepIndex].status);
    let status = 'idle';
    if (statuses.includes('error')) {
      status = 'error';
    } else if (statuses.every((s) => s === 'done')) {
      status = 'done';
    } else if (statuses.includes('running')) {
      status = 'running';
    } else if (statuses.includes('ready')) {
      status = 'ready';
    } else if (statuses.includes('done')) {
      status = 'running';
    }

    let detail = '';
    if (status === 'running') {
      detail = index === 1 && vars.progress ? vars.progress : stage.running;
    } else if (status === 'ready') {
      detail = 'Click “Next” to continue.';
    } else if (status === 'done') {
      detail = stage.done;
    } else if (status === 'error') {
      detail = `Something went wrong: ${stage.steps.map((i) => steps[i]).find((s) => s.status === 'error').note}`;
    }
    const icon = { done: '✓', error: '!' }[status] ?? `<span>${index + 1}</span>`;

    return `<li class="stage ${status}">
      <div class="stage-icon">${icon}</div>
      <div><div class="stage-title">${stage.title}</div><div class="stage-detail">${escapeHtml(detail)}</div></div>
    </li>`;
  }).join('');

  const ready = steps.findIndex((step) => step.status === 'ready');
  const nextStage = STAGES.find((stage) => stage.steps.includes(ready));
  document.getElementById('tracker-next').innerHTML = nextStage
    ? `<p class="tracker-intro"><strong>${escapeHtml(nextStage.title)}.</strong> ${escapeHtml(nextStage.intro)}</p>
      <button class="button primary small" data-action="run" type="button">Next: ${escapeHtml(nextStage.title)} →</button>`
    : '';
}

function fullScript() {
  const header = `// Translate one CMS page with the Redokun API.
// Save as translate-page.mjs and run with: REDOKUN_API_KEY=... node translate-page.mjs
// Replace \`cms\` with the client of your CMS.`;

  return [header, ...steps.map((step) => `// ${steps.indexOf(step)}. ${step.title}\n${step.js()}`)].join('\n\n') + '\n';
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

document.getElementById('tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-language]');
  if (tab) {
    activeLanguage = tab.dataset.language;
    renderCms();
  }
});

document.getElementById('page').addEventListener('input', (event) => {
  const field = FIELDS.find((f) => f.key === event.target.dataset.field);
  if (!field || activeLanguage !== 'en') {
    return;
  }
  store.pages.en[field.key] = field.list
    ? event.target.value.split('\n').map((line) => line.trim()).filter(Boolean)
    : event.target.value;
  saveStore();
  const tabs = document.getElementById('tabs');
  for (const { code } of LANGUAGES) {
    tabs.querySelector(`[data-language="${code}"] .dot`).className = `dot ${translationState(code)}`;
  }
  renderPreview();
});

document.getElementById('steps').addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  const element = event.target.closest('.step');
  if (!target || !element) {
    return;
  }
  const step = steps[Number(element.id.replace('step-', ''))];

  if (target.dataset.action === 'tab') {
    step.tab = target.dataset.tab;
    renderStep(step);
  } else if (target.dataset.action === 'copy') {
    copy(target, step.tab === 'curl' ? step.curl() : step.js());
  } else if (target.dataset.action === 'run' && releaseGate) {
    releaseGate();
  }
});

document.getElementById('steps').addEventListener('toggle', (event) => {
  const element = event.target.closest('.step');
  if (element && event.target.matches('details')) {
    steps[Number(element.id.replace('step-', ''))].open = event.target.open;
  }
}, true);

document.getElementById('step-mode').addEventListener('change', (event) => {
  if (!event.target.checked && releaseGate) {
    releaseGate();
  }
});

document.getElementById('translate').addEventListener('click', () => {
  if (!running) {
    runFlow();
  }
});

document.getElementById('reset').addEventListener('click', () => {
  store = { pages: { en: structuredClone(SAMPLE_PAGE) }, translations: {} };
  saveStore();
  activeLanguage = 'en';
  vars = {};
  for (const step of steps) {
    Object.assign(step, { status: step.run ? 'idle' : 'info', note: '', responses: [], open: false });
  }
  renderAll();
});

document.getElementById('copy-script').addEventListener('click', (event) => copy(event.target, fullScript()));

document.getElementById('tracker-next').addEventListener('click', (event) => {
  if (event.target.closest('[data-action="run"]') && releaseGate) {
    releaseGate();
  }
});

function setCodePanel(open) {
  document.body.classList.toggle('code-open', open);
  document.getElementById('toggle-code').textContent = open ? 'Hide the API calls' : 'Show the API calls';
  localStorage.setItem(`${STORAGE_KEY}:code-open`, open ? '1' : '');
}

document.getElementById('toggle-code').addEventListener('click', () => {
  setCodePanel(!document.body.classList.contains('code-open'));
});
setCodePanel(localStorage.getItem(`${STORAGE_KEY}:code-open`) === '1');

async function copy(button, text) {
  await navigator.clipboard.writeText(text);
  const label = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => {
    button.textContent = label;
  }, 1200);
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

try {
  config = await (await fetch('/demo/config')).json();
} catch {
  // Keep the defaults: the page still renders.
}
pollIntervalMs = config.mode === 'live' ? 10_000 : 1_500;
const mode = document.getElementById('mode');
mode.className = `mode ${config.mode}`;
mode.textContent = config.mode === 'live'
  ? `Live · ${config.apiBase.replace('https://', '')}`
  : 'Mock mode · no real API calls';
renderAll();
