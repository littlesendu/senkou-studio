# Card-key verification

The activation page is intentionally absent from site navigation and includes `noindex` metadata. Its path is an unlisted entry point; access control is enforced by the API and the card state stored in EdgeOne Blob.

## EdgeOne settings

Set `LICENSE_ADMIN_TOKEN` in the project's Cloud Function environment to a random value of at least 32 characters. Do not put it in the static site or the client application. The function stores only SHA-256 card-key hashes in the strong-consistency Blob store `senkou-license-cards`.

## Issue cards

Set `SENKOU_LICENSE_ADMIN_TOKEN` in the local shell to the same admin token, then run `node license-tools/issue-license-cards.mjs 10 30` to issue ten cards with 30 days of access from first activation. The plaintext keys are returned once; save them securely. Each key binds to one device and can be revoked by posting `{ "action": "revoke", "cardKey": "..." }` to the license API with `Authorization: Bearer <admin token>`.

The page and client use `https://senkou.xyz`. Set `SENKOU_SITE_ORIGIN` when issuing cards against a different host. The client requires the live status API to return an active, unexpired authorization each time it starts.
