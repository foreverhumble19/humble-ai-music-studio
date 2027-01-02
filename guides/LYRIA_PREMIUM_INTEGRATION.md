# Nova Premium Music — Google Lyria Integration Plan

**Status:** Designed, not activated.  
**Default:** OFF. No Google Cloud credentials, API calls, billing, or Premium checkout are required while disabled.

## Goal

Add Google Lyria as a separate paid-generation provider for Nova, without changing the existing ACE-Step pipeline:

- **Standard Music:** ACE-Step on the existing Colab Worker #1.
- **Premium Server:** ACE-Step on the existing on-demand Kaggle Worker #2.
- **Premium Music (future):** Google Lyria 3 Pro through the Google Cloud Gemini platform API.

Lyria is a separate generation engine, not a Kaggle/Colab worker. A Lyria request must never be inserted into the ACE-Step worker queue.

## Model and API

Initial model: `lyria-3-pro-preview` (full song).  
Optional later model: `lyria-3-clip-preview` (30-second clips).

Google's current Gemini platform documentation describes Lyria 3 Pro tracks up to 184 seconds, with vocals, lyrics, instrumental mode, and structure controls. The documented API is the Gemini platform Interactions endpoint:

`POST https://aiplatform.googleapis.com/v1/projects/{PROJECT_ID}/locations/global/interactions`

Example request shape (the implementation must follow the current official API schema):

```json
{
  "model": "lyria-3-pro-preview",
  "input": [
    {
      "type": "user_input",
      "content": [
        { "type": "text", "text": "A detailed song brief and approved lyrics..." }
      ]
    }
  ]
}
```

The documented response contains an interaction status and, when complete, audio content. The implementation must handle any non-completed status using the documented interaction retrieval flow rather than assuming every request completes immediately.

**Authentication:** use a dedicated Google Cloud service identity with only the required Vertex AI permissions and OAuth access tokens. Do not put credentials or tokens in browser code, GitHub source, notebook source, or D1. Do not assume a consumer Gemini API key is interchangeable with Vertex AI authentication.

## Safe activation switches

Cloudflare Worker environment variables:

| Variable | Default / purpose |
|---|---|
| `NOVA_LYRIA_ENABLED` | `false`; hard server-side kill switch |
| `NOVA_LYRIA_MODEL` | `lyria-3-pro-preview` |
| `NOVA_GCP_PROJECT_ID` | Empty until configured |
| `NOVA_LYRIA_SERVICE_ACCOUNT_JSON` | Secret; absent while disabled |

Rules:

1. If `NOVA_LYRIA_ENABLED` is absent or not exactly `true`, the provider reports unavailable and refuses generation before any Google request.
2. The UI must hide or show a clearly disabled “Coming later” state while the flag is off. It must not offer a working submit action.
3. Enabling requires credentials, project/API setup, verified billing limits, storage checks, and a deliberate admin activation.
4. Disabling the flag immediately blocks new requests, even if the UI is stale.
5. No automatic fallback from Lyria to ACE-Step (or vice versa): the selected provider must be explicit and shown to the user.

## Request flow when activated

1. User signs in and chooses **Premium Music — Google Lyria**.
2. Frontend sends the song brief and lyrics to a dedicated authenticated Worker route. It never contacts Google directly.
3. Worker verifies the session, ownership, feature flag, request limits, and Premium entitlement/credits.
4. Worker creates a Lyria job record with provider/model, requester, request status, timestamps, and cost estimate. Use an idempotency key to prevent duplicate paid generations on retries.
5. Worker calls the Google Cloud Gemini platform Interactions API using a short-lived OAuth token.
6. Worker tracks completion and safely handles timeouts, rejected prompts, transient errors, and incomplete interactions.
7. On success, Worker validates the returned audio type/size, stores exactly one audio file in Nova's existing Google Drive Songs folder, and writes the matching song metadata/package.
8. Worker marks the job complete and makes it available in My Music using the existing library/audio playback path.
9. Failed requests do not deduct customer credits. Record provider cost only when Google confirms a billable generation; reconcile uncertain timeouts before retrying.

## Data separation

Use a provider-aware job record (or a separate `nova_lyria_jobs` table) so Lyria jobs cannot be claimed by Colab/Kaggle polling workers. Recommended fields:

- `id`, `google_sub`, `provider`, `model`
- `status` (`queued`, `submitting`, `processing`, `generated`, `failed`)
- `interaction_id`, `idempotency_key`
- `title`, `prompt`, `lyrics`, `audio_drive_id`, `audio_filename`
- `estimated_cost_usd`, `actual_cost_usd`, `created_at`, `updated_at`, `error_code`

Do not expose Google credentials, raw provider tokens, or internal service-account details in API responses or logs.

## Credits and spending protection

The API price currently listed by Google Cloud for Lyria 3 Pro is **US$0.08 per full-song generation**; Lyria 3 30-second clips are listed at **US$0.04**. Prices and model availability can change, so re-check Google's pricing before activation.

Before accepting paid customers:

- Set a hard daily and monthly provider spend cap.
- Set a per-user generation limit and a maximum concurrent request count.
- Calculate Nova credit pricing to cover provider cost, payment fees, storage, refunds, and margin.
- Require sufficient credits before submitting to Google.
- Never let frontend values set the price or bypass entitlement checks.
- Add an admin kill switch and a visible service status.
- Test cost accounting, retries, duplicate prevention, and refunds with controlled test requests.

No credit deduction or customer charge is implemented by this design document.

## Rollout checklist

- [ ] Confirm Google Cloud project, Lyria availability, current model/API contract, terms, and commercial-use conditions.
- [ ] Create a dedicated least-privilege service identity and store its JSON only as a Cloudflare secret.
- [ ] Set Google Cloud budget alerts and quota limits.
- [ ] Implement the isolated Worker provider and database records.
- [ ] Add an admin-only activation switch; keep it OFF by default.
- [ ] Add Premium Music UI with an explicit provider label and clear price/credit cost.
- [ ] Test one controlled generation, audio storage, library playback, and rename behavior.
- [ ] Verify provider spend and credit ledger before opening to customers.

## Official references

- [Lyria model overview](https://docs.cloud.google.com/gemini/platform/models/music)
- [Generate music with Lyria / Interactions API](https://docs.cloud.google.com/gemini/platform/models/music/generate-music)
- [Lyria 3 model details](https://docs.cloud.google.com/gemini/platform/models/lyria/lyria-3)
- [Google Cloud model pricing](https://cloud.google.com/model-garden/pricing)

**Implementation boundary:** This file is an architecture plan only. It does not change the live Worker, website, Colab notebook, Kaggle notebook, D1 database, Google Cloud project, or billing settings.
