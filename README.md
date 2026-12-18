# Redokun API demo

See how the [Redokun API](https://developers.redokun.com) works before you write any code.

This demo is a small fake CMS ("Acme CMS") with one product page. Click **Translate with Redokun** and the page is translated into French and German through the API. Then the translated text goes back into the CMS fields.

![The demo after a translation: the Acme CMS product page with its English fields, a live preview and the French and German tabs](docs/screenshot.png)

Open **Show the API calls** to see each request that the button sends, with the response it gets back. Every call comes with JavaScript and curl code that you can copy into your own integration.

**📘 Documentation:** the full API reference, with authentication, errors and rate limits, is at **https://developers.redokun.com**. Read it when you build your own integration.

## What the demo does

The **Translate with Redokun** button runs the full flow of an integration:

1. **Upload** the page to Redokun as a JSON file (`POST /v1/documents`).
2. **Wait** until Redokun has read the file (`GET /v1/documents/{id}`).
3. **Pre-translate** it, first from your translation memory, then with AI (`POST /v1/documents/{id}/translations`).
4. **Generate** the translated files (`POST /v1/documents/{id}/translations/{code}/generate`).
5. **Download** them (`GET /v1/documents/{id}/translations/{code}/download`).
6. **Update** the CMS: the translated fields replace the old ones in the French and German tabs.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.19 or later.

```bash
git clone https://github.com/redokun/redokun-public-api-demo.git
cd redokun-public-api-demo
npm install
npm run dev
```

Open http://localhost:8787.

The demo starts in **mock mode**. It doesn't call Redokun: a fake API answers with the same responses and statuses as the real one, on a short timer. You need no account, and it costs nothing. The badge at the top of the page says "Mock mode · no real API calls".

## Use your own Redokun account

To translate for real, connect the demo to your Redokun team with an API key.

1. Create an API key in Redokun. See [Connect your tools to Redokun with the API](https://help.redokun.com/article/178-connect-your-tools-to-redokun-with-the-api-beta). The API is part of the Premium and Basic plans.
2. Copy `.dev.vars.example` to `.dev.vars`.
3. Paste your key after `REDOKUN_API_KEY=`.
4. Stop the demo and start it again with `npm run dev`.

The badge now says "Live · api.redokun.com".

> **Live mode uses your real account.** Each click on **Translate with Redokun** creates a new document in your team and uses words of your plan. If your plan has no words left, the generate step stops with an error `402`.

Your key stays in `.dev.vars`, on your computer. The browser never sees it: the demo sends each call through a small local server, which adds the key. Git ignores `.dev.vars`, so you can't commit it by mistake.

## Things to try

- **Step by step.** Turn it on before you click **Translate with Redokun**. The demo then stops before each stage and explains it. Click **Next** to continue.
- **Translation memory.** After a first translation, change one sentence of the English page. The French and German pages now show a note: the English page changed after the translation. Translate again: Redokun reuses the sentences that didn't change, and only the new sentence is translated with AI.
- **Copy full script.** This button copies all the steps as one Node.js script, ready to run with your key.

## Help

- API reference: https://developers.redokun.com
- Questions or problems: write to support@redokun.com.

## License

MIT. See [LICENSE](LICENSE). You can copy the code into your own integration.
