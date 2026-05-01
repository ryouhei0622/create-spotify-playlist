# Spotify Playlist Helper

Spotify Web API を使って、ローカルからプレイリストを新規作成して曲を順番どおりに追加する最小構成です。実装は TypeScript です。

## 必要な準備

1. Spotify アカウントを用意する
2. [Spotify for Developers](https://developer.spotify.com/dashboard/) で App を作成する
3. App の `Client ID` を控える
4. Redirect URI に `http://127.0.0.1:8787/callback` を登録する
5. Bun 1.3 以上を使える状態にする
6. `.env.example` を `.env` にコピーして `SPOTIFY_CLIENT_ID` を入れる
7. `playlist-config.json` のプレイリスト名と曲順を編集する

## 実行

```bash
cd spotify
bun install
cp .env.example .env
bun run start
```

ブラウザでログイン許可すると、ローカルサーバーがコールバックを受け取ってプレイリストを作成します。

型チェックだけしたい場合:

```bash
bun run typecheck
```

整形と lint:

```bash
bun run format
bun run lint
bun run lint:check
```

## ファイル

- `.env`
  - `SPOTIFY_CLIENT_ID`
  - `SPOTIFY_REDIRECT_URI`
- `playlist-config.json`
  - `name`
  - `public`
  - `tracks`

## 補足

- パッケージ管理と実行ランタイムは `bun` 前提です
- Yagura に合わせて `Biome` で format / lint を回します
- 型チェック用に `typescript` と `@types/node` を devDependencies に入れています
- `lefthook` を入れてあり、`bun install` 時に `pre-push` hook が入ります
- `pre-push` では `format:check` `lint:check` `typecheck` を実行します
- 初回認証後、トークンは `.spotify-token.json` に保存されます
- 追加APIは 1 回 100 件までなので、スクリプト側で自動分割します
- 検索結果は `limit=1` なので、同名曲が多い場合は検索文字列を少し具体化してください
- 利用スコープは `playlist-modify-private` `playlist-modify-public` `user-read-private` です
