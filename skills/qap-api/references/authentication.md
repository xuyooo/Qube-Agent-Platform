# Authentication

For **bearerAuth** operations, including the Workspace Sandbox API, send a **QAP Service Token** via the `Authorization` header:

```
Authorization: Bearer <token>
```

## Obtain a Service Token

1. Sign in to the QAP Web UI and go to **Integration → Tokens** (route `/integration/tokens`)
2. Click **Create Service Token**, enter a Name, and confirm
3. Copy the token from the dialog (**shown only once**)

## appClientAuth

**Type:** http basic

Send `Authorization: Basic <base64(client_id:client_secret)>` for Apps API operations.

Application client id and secret, registered under /api/applications
