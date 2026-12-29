# How MCP clients sign in

Research date: 2026-12-25. All links were read on that day.

## Conclusion

Maal issues its own tokens for MCP from D1, and WorkOS only signs the person in. Every client below then
connects with nothing but `https://maal.is/mcp`. The rules are in
[section 7.4 of the specification](../architecture/local-first-rewrite-spec.md).

## What the specification asks

| Version                                                                                              | Finding the sign-in server                                                                            | Getting a client ID                                                                       |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [2025-03-26](https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization)           | Server metadata on the MCP host, or else the fixed paths `/authorize`, `/token`, and `/register`      | Dynamic registration                                                                      |
| [2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)           | Protected resource metadata, named by the `401`, then server metadata. Adds the `resource` parameter. | Dynamic registration                                                                      |
| [2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)           | The same, and the metadata may also sit at a well-known address                                       | Client ID metadata documents, or dynamic registration                                     |
| [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) (current) | The same, and `iss` in the answer to the client                                                       | Metadata documents. Dynamic registration is deprecated, and stays for at least 12 months. |

Terms used below:

- **Metadata document**: the client ID is a web address that describes the client.
- **Dynamic registration**: the client posts its description and gets an ID.
- **PKCE**: the client proves it started the sign-in. Every version requires it.
- **`resource`**: the address the token is for. A token for one service must not work at another.

The current version also requires exact redirect addresses, short-lived tokens, and refresh tokens that change
at every use. The [client credentials extension](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials)
covers programs without a person.

## What each client uses

| Client                                                                                                   | Metadata document | Dynamic registration | Own client ID | Key in a header | Sends the person back to                                   |
| -------------------------------------------------------------------------------------------------------- | ----------------- | -------------------- | ------------- | --------------- | ---------------------------------------------------------- |
| [Claude](https://claude.com/docs/connectors/building/authentication) (web, desktop, phone)               | Yes               | Yes                  | Yes           | Yes             | `https://claude.ai/api/mcp/auth_callback`                  |
| [Claude Code](https://code.claude.com/docs/en/mcp)                                                       | Yes               | Yes                  | Yes           | Yes             | `http://localhost:<any port>/callback`                     |
| [ChatGPT](https://developers.openai.com/plugins/build/auth)                                              | Yes               | Yes                  | Yes           | No              | `https://chatgpt.com/connector_platform_oauth_redirect`    |
| [Codex](https://learn.chatgpt.com/docs/extend/mcp)                                                       | Yes               | Yes                  | Yes           | Yes             | `http://127.0.0.1:<any port>/callback`                     |
| [Cursor](https://cursor.com/docs/mcp)                                                                    | Not documented    | Yes                  | Yes           | Yes             | `http://localhost:8787/callback` or its website            |
| [VS Code](https://code.visualstudio.com/api/extension-guides/ai/mcp)                                     | Yes               | Yes                  | Yes           | Not checked     | `http://127.0.0.1:33418/` or `https://vscode.dev/redirect` |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md)             | Not documented    | Yes                  | Yes           | Yes             | `http://localhost:<any port>/oauth/callback`               |
| [Goose](https://github.com/block/goose/blob/main/documentation/docs/getting-started/using-extensions.md) | Yes               | Yes                  | Yes           | Not checked     | Not documented                                             |
| [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/authorization)           | Yes               | Yes                  | Yes           | Yes             | `http://127.0.0.1:6274` or `:6276`, `/oauth/callback`      |

The Cursor address now forwards to a page that calls the product Grok Build.

Details that decide whether a client works:

- **Claude** uses a metadata document only when the server also lists `none` as a way to authenticate. It
  requires `resource` to equal the address the person typed, and waits 10 seconds for an answer.
- **Claude** lets the person choose the header for a key: `Authorization` with or without `Bearer`, `x-api-key`,
  `api-key`, `x-api-token`, `x-auth-token`, or a name they type. So Maal knows a key by its form, in any header.
- **Claude Code and Codex** pick a random port, so the port of an address on the person's own computer can't be
  part of the comparison.
- **ChatGPT and Codex** use their stable return address only when the server sends `iss` and says so in its
  metadata. ChatGPT supports neither client credentials nor a pasted key.
- **ChatGPT's** document prefers a signed method (`private_key_jwt`) and also lists `none`. It uses what both
  sides support, so Maal needs only `none`.
- **Gemini CLI** refuses an answer without `iss` when the metadata promises it.
- **Token requests are forms without an `Origin` header.** SvelteKit refuses those, so the Worker answers them
  before SvelteKit does.
- **None of these clients** needs the client credentials grant. The official SDK offers it for scripts.

## Where tokens come from

|                                                 | WorkOS AuthKit                                                                                                   | Cloudflare's `workers-oauth-provider` 1.5.0                                                                                            | Maal's own endpoints on D1 (chosen)        |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Clients that work                               | All, after turning on both registration methods                                                                  | All                                                                                                                                    | All                                        |
| Household choice and scopes on the consent page | No. [Its page](https://workos.com/docs/authkit/mcp) picks one organization at most                               | Yes, our page                                                                                                                          | Yes, our page                              |
| Access ends at the next request                 | Only with our own check beside it                                                                                | Only with our own check: its storage, KV, can lag behind                                                                               | Yes, one D1 row decides                    |
| A code works exactly once                       | WorkOS's job                                                                                                     | [Not guaranteed](https://github.com/cloudflare/workers-oauth-provider/blob/main/docs/authorization-server.md): KV can't make it atomic | Yes, one atomic D1 update                  |
| A stolen refresh token is noticed               | A rotated token stops working. The documentation names no alarm.                                                 | No. The previous token works until the new one is used.                                                                                | Yes, a late second use ends the connection |
| New things to set up                            | Dashboard settings per environment                                                                               | A KV namespace per environment                                                                                                         | Nothing                                    |
| Cost                                            | [Free up to 1 million monthly users](https://workos.com/pricing). Whether MCP sign-in costs extra was not clear. | KV reads and writes                                                                                                                    | D1 reads and writes                        |
| Security code we own                            | Least                                                                                                            | Consent page and checks                                                                                                                | Most: about 1,300 lines                    |

AuthKit would leave the household choice on a second page of our own, and Cloudflare's library would keep the
connection in KV and the permission in D1. Both need Maal's own check at every request, which is where the
access rules already live. The price of the chosen way is more security code of our own, so
`tests/unit/mcp-oauth-d1.spec.ts` runs each attack against it.

Nothing changes in the WorkOS dashboard. The sign-in uses the callback address that is already registered.

## An OAuth client made by hand

Every client above registers itself, and most also accept a client ID and secret that a person fills in. Claude
calls it "Your own OAuth client". People create one in the settings, below the connected agents. The form
offers the return addresses of Claude and ChatGPT from the table above, and takes any other.

## What Maal leaves out

- **`private_key_jwt`, DPoP, and enterprise-managed sign-in.** No client above needs them.
- **OpenID discovery** (`/.well-known/openid-configuration`). Clients try it only when the OAuth metadata is
  missing.
- **Agents that run inside a web page of another site.** They can sign in, but `/mcp` itself accepts browser
  requests only from Maal's own addresses, as the specification asks of a server.
