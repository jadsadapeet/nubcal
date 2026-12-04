import express, { type ErrorRequestHandler } from 'express';
import { HTTPFetchError, middleware, SignatureValidationFailed, type webhook } from '@line/bot-sdk';
import { waitUntil } from '@vercel/functions';
import { config } from './config.js';
import { GeminiEstimator } from './calorie/gemini.js';
import { handleEvent } from './line/handler.js';

const estimator = new GeminiEstimator(config.gemini.apiKey, config.gemini.model, config.gemini.fallbackModels);
const app = express();

app.get('/', (_req, res) => {
  res.send('nubcal ok');
});

// Do NOT put express.json() before this route: the LINE middleware needs the raw body to verify the signature.
app.post('/webhook', middleware({ channelSecret: config.line.channelSecret }), (req, res) => {
  const body = req.body as webhook.CallbackRequest;

  // Acknowledge first so LINE doesn't time out while the LLM runs.
  res.sendStatus(200);

  // On Vercel the function may be frozen once the response is sent; waitUntil keeps it
  // alive until every event is handled. (Outside Vercel it's a no-op and the promise just runs.)
  waitUntil(
    Promise.all(
      body.events.map((event) => {
        console.log('event', event.type, event.type === 'message' ? event.message.type : '');
        return handleEvent(event, estimator).catch((err: unknown) => {
          if (err instanceof HTTPFetchError) {
            console.error('LINE API error', err.status, err.body);
          } else {
            console.error('event handling failed', err);
          }
        });
      }),
    ),
  );
});

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof SignatureValidationFailed) {
    res.status(401).send('invalid signature');
    return;
  }
  console.error(err);
  res.status(500).end();
};
app.use(onError);

// Vercel imports the app and serves it; listen only when run directly (npm run dev / start).
if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    console.log(`nubcal listening on :${config.port}`);
  });
}

export default app;
