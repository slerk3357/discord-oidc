# Discord OIDC Provider for Cloudflare Access（GitHub Actions 自動デプロイ版）

[Erisa/discord-oidc-worker](https://github.com/Erisa/discord-oidc-worker) を元に、次の変更を加えたものです。

- `main` への push で GitHub Actions が Cloudflare Workers に自動デプロイ
- 認証情報は `config.json` ではなく GitHub Actions の Secrets から Worker の Secrets として登録
- **Bot が参加しているサーバーのメンバーかどうか**で認証（非メンバーは Worker 側でログイン拒否）
- ID トークンの署名鍵は KV ではなく Worker の Secret（`SIGNING_KEY`）に保存。初回デプロイ時に Actions が自動生成
- PKCE（S256）必須。Access から届いた値を Discord に受け渡して照合させ、`/token` では Access の Client Secret も検証
- Worker 名は GitHub の Variables の `WORKER_NAME`（必須）で指定
- `CUSTOM_DOMAIN`（GitHub の Variables または Secrets）があればカスタムドメインのみで公開、無ければ workers.dev で公開
- メンバーには `member_guilds`（所属しているサーバー ID の配列）と `roles:<サーバーID>`（ロール ID の配列）クレームを付与

## 1. 事前準備

1. **Discord アプリ**（https://discord.com/developers/applications）
   - OAuth2 → Redirects に `https://<TEAM>.cloudflareaccess.com/cdn-cgi/access/callback` を追加
   - Client ID / Client Secret を控える
   - Bot → Reset Token でトークンを控える。**「Public Bot」はオフ**にする（他人が自分のサーバーに Bot を入れて認証を通せないようにするため）
   - OAuth2 → URL Generator で `bot` スコープ（権限なし）の URL を作り、対象サーバーに Bot を招待
2. **Cloudflare**
   - API トークンを作成し、アカウント ID も控える。権限は Account「Workers Scripts: Edit」に加え、カスタムドメインを使う場合は対象ゾーンの Zone「Workers Routes: Edit」も付与（テンプレート「Edit Cloudflare Workers」なら両方含まれます）

## 2. GitHub Secrets（Settings → Secrets and variables → Actions）

| 名前 | 値 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API トークン |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare アカウント ID |
| `DISCORD_CLIENT_ID` | Discord の Client ID |
| `DISCORD_CLIENT_SECRET` | Discord の Client Secret |
| `DISCORD_TOKEN` | Bot トークン |
| `REDIRECT_URL` | `https://<TEAM>.cloudflareaccess.com/cdn-cgi/access/callback` |

### Worker 名（必須）

Settings → Secrets and variables → Actions（Environment を使う場合は production の画面）の **Variables** に `WORKER_NAME`（例：`discord-oidc`）を登録してください。英小文字・数字・ハイフンのみ、63 文字以内です。workers.dev で公開する場合の URL は `<WORKER_NAME>.<SUBDOMAIN>.workers.dev` になります。

名前を変えると別の Worker として新しく作られ、署名鍵も新しく生成されます。古い Worker は自動では消えないので、不要ならダッシュボードから削除してください。

### カスタムドメイン（任意）

Settings → Secrets and variables → Actions → **Variables** に `CUSTOM_DOMAIN`（例：`auth.example.com`）を登録すると、そのドメインだけで公開し、workers.dev とプレビュー URL は無効になります。値はホスト名のみ（`https://` やパスは不可）。ドメインは同じ Cloudflare アカウントで管理しているゾーンである必要があります。Variables に無ければ Secrets の `CUSTOM_DOMAIN` を使い、どちらも無ければ workers.dev で公開します。`wrangler.toml` に直接書く必要はありません。

署名鍵（`SIGNING_KEY`）は GitHub Secrets に登録する必要はありません。Worker にまだ無ければデプロイ時に自動生成され、Worker の Secret にだけ保存されます（以後の push では作り直しません）。

設定後、`main` に push するか Actions タブから「Deploy Worker」を手動実行するとデプロイされます。

## 3. 認証の挙動（`wrangler.toml` の `[vars]`）

- `REQUIRE_GUILD_MEMBERSHIP = "true"`：対象サーバーのどれにも所属していないユーザーは Worker がログインを拒否します（Access 側の画面ではエラーとして表示されます）
- `ALLOWED_GUILD_IDS = ""`：空なら **Bot が参加している全サーバー** が対象。特定サーバーに限定するならカンマ区切りで ID を記入

### 署名鍵のローテーション

Actions タブ → 「Deploy Worker」→ Run workflow で「署名鍵を新しく作り直す」にチェックを入れて実行します。切り替えの瞬間にログイン途中だった人は、もう一度ログインすれば通ります。

## 4. Cloudflare Access 側の設定

Zero Trust → Integrations → Identity providers → Add new → OpenID Connect

- App ID / Client secret：Discord の Client ID / Client Secret
以下の `<HOST>` は、カスタムドメインを使う場合はそのドメイン、使わない場合は `<WORKER_NAME>.<SUBDOMAIN>.workers.dev` です。

- Auth URL：`https://<HOST>/authorize/email`
- Token URL：`https://<HOST>/token`
- Certificate URL：`https://<HOST>/jwks.json`
- PKCE：**有効（必須。無効だとログインできません）**
- OIDC Claims：`id`、`preferred_username`、`member_guilds`（ロールで絞るなら `roles:<サーバーID>` も）

Access アプリのポリシーでこの IdP を選び、Include に「Login Methods: Discord」を指定すれば「Bot 参加サーバーのメンバーなら誰でも」になります。さらに絞る場合は OIDC Claims ルールで `member_guilds` = サーバー ID、または `roles:<サーバーID>` = ロール ID を指定してください。

---

# Discord OIDC Provider for Cloudflare Access

Simply put: Allows you to authorise with Cloudflare Access using your Discord account via a Cloudflare Worker. Wraps OIDC around the Discord OAuth2 API to achieve this, storing signing keys in KV. 

Process flow was inspired by [kimcore/discord-oidc](https://github.com/kimcore/discord-oidc) but rewritten entirely for [Cloudflare Workers](https://workers.cloudflare.com/) and [Hono](https://honojs.dev/).

Some ideas were also taken from [eidam/cf-access-workers-oidc](https://github.com/eidam/cf-access-workers-oidc).

Show them some love!

## Setup

Requirements:
- A Cloudflare Access account - make sure you've gone through the onboarding flow and have a `NAME.cloudflareaccess.com` subddomain.
- A [Discord developer application](https://discord.com/developers/applications) to use for OAuth2.
    - Add a redirect URI `https://YOURNAME.cloudflareaccess.com/cdn-cgi/access/callback` to the Discord application.
- An installation of Node.js

Steps:
- Clone the repository and `cd` into it: `git clone https://github.com/Erisa/discord-oidc-worker.git && cd discord-oidc-worker`
- Install dependencies: `npm install`
- Create a KV namespace on Cloudflare [here](https://dash.cloudflare.com/?to=/:account/workers/kv/namespaces).
- Edit `wrangler.toml` to use your new KV namespace ID.
- Copy `config.sample.json` to `config.json`.
- Add your Discord application ID and OAuth2 secret to `config.json`.
- Edit your Cloudflare Access subdomain into `config.json` under `redirectURL`. This should be the same URL you added to Discord.
- Publish the Worker with `npx wrangler publish`!

## Usage

- Go to the [Cloudflare Zero Trust dashboard](https://one.dash.cloudflare.com)
- Navigate to Settings > Authentication, select "Add new" under Login methods, select OpenID Connect.
- Fill the following fields:
    - Name: Whatever you want, e.g. `Discord`
    - App ID: Your Discord application ID.
    - Client secret: Your Discord application OAuth2 secret.
    - Auth URL: `https://discord-oidc.YOURNAME.workers.dev/authorize/email` or swap out `/email` for `/guilds` to include the Guilds scope.
    - Token URL:  `https://discord-oidc.YOURNAME.workers.dev/token`
    - Certificate URL: `https://discord-oidc.YOURNAME.workers.dev/jwks.json`
    - Proof Key for Code Exchange (PKCE): Enabled
    - OIDC Claims:
        - Email is included automatically without being set here.
        - It would be recommended to add `id` here, as the users unique Discord user ID.
        - `preferred_username` will map to the users username and discrim if they have one e.g. `Erisa#9999` or `erisachu`
        - `name` will map to the non-unique Display Name of the user, or username if there is none. E.g. `Erisa`. Basically a safer form of `global_name`, which might sometimes be null.
        - If the Auth URL is `/guilds` then the `guilds` claim can be used to provide a list of guild IDs.
        - Anything else from here will work: https://discord.com/developers/docs/resources/user#user-object-user-structure
- See the Examples section below for help with constructing policies.

## Usage with roles
- Follow the above setup, making sure to use the `/guilds` auth URL.
- Create a Discord Bot for the OAuth2 application, generate an OAuth2 URL with the `bot` scope and use it to invite the bot to your server.
    - The bot does not need any permissions, it just needs to exist in the server.
- Generate a bot token and paste it into `npx wrangler secret put DISCORD_TOKEN`.
- Populate `config.json` with a list of server IDs that you wish to check user roles for. **Make sure the bot is a member of all servers in this list**.
- Edit the OIDC provider in Cloudflare Access and add the server IDs as claims prefixed with `roles:`, e.g. `roles:438781053675634713`
- When creating a policy, reference the `roles:` claims as the name, and use the role ID as the claim value. This will match users in that server who have that role.

Example config for a roles setup:
```json
{
    "clientId": "1056005449054429204",
    "clientSecret": "aaaaaaaaaaaaa",
    "redirectURL": "https://erisa.cloudflareaccess.com/cdn-cgi/access/callback",
    "serversToCheckRolesFor": [
        "438781053675634713"
    ]
}
```

## Examples
My setup, as an example:

![](https://up.erisa.uk/firefox_5978jWH1ti.png)
![](https://up.erisa.uk/firefox_9Hzgvt2FiP.png)

To use this in a policy, simply enable it as an Identity provider in your Access application and then create a rule using `OIDC Claims` and the relevant claim above. Make sure the claim has been added to your provider in the steps above.

With roles:

![](https://up.erisa.uk/firefox_rfqxMIRj8t.png)

This example would allow me to access the application if I was myself on Discord or if I was a member of a specific server:
![](https://up.erisa.uk/firefox_1w0BXtk80X.png)

## Security

If you find a security vulnerability in this repository, do NOT create an Issue or Pull Request. Please contact me through email or message (There are links on my GitHub profile). If you create an issue for an active security vulnerability I will save the information and delete the issue.

Alternatively, you can try out a new GitHub feature for Security Advisories: https://github.com/Erisa/discord-oidc-worker/security
