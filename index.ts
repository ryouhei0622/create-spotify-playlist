import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

type EnvConfig = Record<string, string | undefined> & {
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_REDIRECT_URI?: string;
};

type PlaylistConfig = {
  name: string;
  public: boolean;
  tracks: string[];
};

type SavedToken = {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

type SpotifyUser = {
  id: string;
  display_name: string | null;
};

type SpotifyArtist = {
  name: string;
};

type SpotifyTrack = {
  uri: string;
  name: string;
  artists: SpotifyArtist[];
};

type SearchTracksResponse = {
  tracks: {
    items: SpotifyTrack[];
  };
};

type SpotifyPlaylist = {
  id: string;
  name: string;
  external_urls: {
    spotify: string;
  };
};

type AuthorizeUrlParams = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scopes: string[];
};

type TokenExchangeParams = {
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
};

type RefreshTokenParams = {
  clientId: string;
  refreshToken: string;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ENV_PATH = path.join(__dirname, ".env");
const CONFIG_PATH = path.join(__dirname, "playlist-config.json");
const TOKEN_PATH = path.join(__dirname, ".spotify-token.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getErrorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const code = error.code;
  return typeof code === "string" ? code : undefined;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseEnvFile(text: string): EnvConfig {
  const entries: EnvConfig = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = line.slice(0, separatorIndex).trim();
    const rawValue = line.slice(separatorIndex + 1).trim();
    const value = rawValue.replace(/^(['"])(.*)\1$/, "$2");
    entries[key] = value;
  }

  return entries;
}

async function loadEnv(): Promise<EnvConfig> {
  try {
    const text = await fs.readFile(ENV_PATH, "utf8");
    return parseEnvFile(text);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      throw new Error(
        ".env がありません。.env.example をコピーして作成してください。",
      );
    }
    throw error;
  }
}

async function loadConfig(): Promise<PlaylistConfig> {
  const text = await fs.readFile(CONFIG_PATH, "utf8");
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed)) {
    throw new Error("playlist-config.json の形式が不正です。");
  }

  const { name, public: isPublic, tracks } = parsed;

  if (
    typeof name !== "string" ||
    !Array.isArray(tracks) ||
    tracks.length === 0
  ) {
    throw new Error("playlist-config.json の name または tracks が不正です。");
  }

  if (!tracks.every((track) => typeof track === "string")) {
    throw new Error(
      "playlist-config.json の tracks は文字列配列で指定してください。",
    );
  }

  if (typeof isPublic !== "boolean") {
    throw new Error(
      "playlist-config.json の public は true または false を指定してください。",
    );
  }

  return {
    name,
    public: isPublic,
    tracks,
  };
}

function createCodeVerifier(): string {
  return crypto.randomBytes(64).toString("base64url");
}

function createCodeChallenge(codeVerifier: string): string {
  return crypto.createHash("sha256").update(codeVerifier).digest("base64url");
}

function buildAuthorizeUrl({
  clientId,
  redirectUri,
  codeChallenge,
  state,
  scopes,
}: AuthorizeUrlParams): string {
  const url = new URL("https://accounts.spotify.com/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    code_challenge_method: "S256",
    code_challenge: codeChallenge,
    state,
    scope: scopes.join(" "),
  }).toString();
  return url.toString();
}

function waitForAuthorizationCode(
  redirectUri: string,
  expectedState: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const redirectUrl = new URL(redirectUri);
    const port = Number(redirectUrl.port);

    if (!port) {
      reject(
        new Error(
          "SPOTIFY_REDIRECT_URI にはポートを含めてください。例: http://127.0.0.1:8787/callback",
        ),
      );
      return;
    }

    let server: http.Server;

    const timeoutId = setTimeout(
      () => {
        server.close(() =>
          reject(
            new Error(
              "認証がタイムアウトしました。5分以内にブラウザで許可してください。",
            ),
          ),
        );
      },
      5 * 60 * 1000,
    );

    server = http.createServer((req, res) => {
      const requestPath = req.url ?? "/";
      const requestUrl = new URL(
        requestPath,
        `${redirectUrl.protocol}//${redirectUrl.host}`,
      );

      if (requestUrl.pathname !== redirectUrl.pathname) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }

      const code = requestUrl.searchParams.get("code");
      const state = requestUrl.searchParams.get("state");
      const error = requestUrl.searchParams.get("error");

      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`Spotify authorization failed: ${error}`);
        clearTimeout(timeoutId);
        server.close(() =>
          reject(new Error(`Spotify authorization failed: ${error}`)),
        );
        return;
      }

      if (!code) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Missing code");
        return;
      }

      if (state !== expectedState) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid state");
        clearTimeout(timeoutId);
        server.close(() => reject(new Error("state mismatch")));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Spotify authorization completed. This tab can be closed.");
      clearTimeout(timeoutId);
      server.close(() => resolve(code));
    });

    server.on("error", (error) => {
      clearTimeout(timeoutId);
      if (getErrorCode(error) === "EADDRINUSE") {
        reject(
          new Error(
            `ポート ${redirectUrl.port} が使用中です。SPOTIFY_REDIRECT_URI のポートを変えるか、使用中のプロセスを停止してください。`,
          ),
        );
        return;
      }
      reject(error);
    });

    server.listen(port, redirectUrl.hostname);
  });
}

async function exchangeCodeForToken({
  clientId,
  redirectUri,
  code,
  codeVerifier,
}: TokenExchangeParams): Promise<TokenResponse> {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });

  if (!response.ok) {
    throw new Error(
      `Token exchange failed: ${response.status} ${await response.text()}`,
    );
  }

  return (await response.json()) as TokenResponse;
}

async function refreshAccessToken({
  clientId,
  refreshToken,
}: RefreshTokenParams): Promise<TokenResponse> {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  if (!response.ok) {
    throw new Error(
      `Token refresh failed: ${response.status} ${await response.text()}`,
    );
  }

  return (await response.json()) as TokenResponse;
}

async function readSavedToken(): Promise<SavedToken | null> {
  try {
    const text = await fs.readFile(TOKEN_PATH, "utf8");
    return JSON.parse(text) as SavedToken;
  } catch (error) {
    if (getErrorCode(error) === "ENOENT" || error instanceof SyntaxError)
      return null;
    throw error;
  }
}

async function saveToken(token: SavedToken): Promise<void> {
  await fs.writeFile(TOKEN_PATH, JSON.stringify(token, null, 2), {
    mode: 0o600,
  });
}

async function getAccessToken(env: EnvConfig): Promise<string> {
  const savedToken = await readSavedToken();
  const now = Date.now();

  if (
    savedToken?.access_token &&
    savedToken.expires_at &&
    now < savedToken.expires_at - 60_000
  ) {
    return savedToken.access_token;
  }

  if (savedToken?.refresh_token && env.SPOTIFY_CLIENT_ID) {
    const refreshed = await refreshAccessToken({
      clientId: env.SPOTIFY_CLIENT_ID,
      refreshToken: savedToken.refresh_token,
    });

    const nextToken: SavedToken = {
      access_token: refreshed.access_token,
      refresh_token: refreshed.refresh_token ?? savedToken.refresh_token,
      expires_at: now + refreshed.expires_in * 1000,
    };

    await saveToken(nextToken);
    return nextToken.access_token;
  }

  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_REDIRECT_URI) {
    throw new Error(
      "SPOTIFY_CLIENT_ID または SPOTIFY_REDIRECT_URI が未設定です。",
    );
  }

  const codeVerifier = createCodeVerifier();
  const codeChallenge = createCodeChallenge(codeVerifier);
  const state = crypto.randomBytes(16).toString("hex");
  const scopes = [
    "playlist-modify-private",
    "playlist-modify-public",
    "user-read-private",
  ];
  const authorizeUrl = buildAuthorizeUrl({
    clientId: env.SPOTIFY_CLIENT_ID,
    redirectUri: env.SPOTIFY_REDIRECT_URI,
    codeChallenge,
    state,
    scopes,
  });

  console.log("1. Open this URL in your browser:");
  console.log(authorizeUrl);
  console.log("");
  console.log(
    `2. After login, Spotify will redirect to ${env.SPOTIFY_REDIRECT_URI}`,
  );
  console.log("   This script is waiting for that callback...");

  const code = await waitForAuthorizationCode(env.SPOTIFY_REDIRECT_URI, state);
  const token = await exchangeCodeForToken({
    clientId: env.SPOTIFY_CLIENT_ID,
    redirectUri: env.SPOTIFY_REDIRECT_URI,
    code,
    codeVerifier,
  });

  const nextToken: SavedToken = {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: Date.now() + token.expires_in * 1000,
  };

  await saveToken(nextToken);
  return nextToken.access_token;
}

async function spotifyRequest<T>(
  accessToken: string,
  url: string | URL,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw new Error(
      `Spotify API error: ${response.status} ${await response.text()}`,
    );
  }

  return (await response.json()) as T;
}

async function getCurrentUser(accessToken: string): Promise<SpotifyUser> {
  return spotifyRequest<SpotifyUser>(
    accessToken,
    "https://api.spotify.com/v1/me",
  );
}

async function searchTrack(
  accessToken: string,
  query: string,
): Promise<SpotifyTrack | null> {
  const url = new URL("https://api.spotify.com/v1/search");
  url.search = new URLSearchParams({
    q: query,
    type: "track",
    limit: "1",
  }).toString();

  const data = await spotifyRequest<SearchTracksResponse>(accessToken, url);
  return data.tracks.items[0] ?? null;
}

async function createPlaylist(
  accessToken: string,
  config: PlaylistConfig,
): Promise<SpotifyPlaylist> {
  return spotifyRequest<SpotifyPlaylist>(
    accessToken,
    "https://api.spotify.com/v1/me/playlists",
    {
      method: "POST",
      body: JSON.stringify({
        name: config.name,
        public: config.public,
      }),
    },
  );
}

async function addTracks(
  accessToken: string,
  playlistId: string,
  uris: string[],
): Promise<void> {
  for (let index = 0; index < uris.length; index += 100) {
    const chunk = uris.slice(index, index + 100);
    await spotifyRequest(
      accessToken,
      `https://api.spotify.com/v1/playlists/${playlistId}/items`,
      {
        method: "POST",
        body: JSON.stringify({ uris: chunk }),
      },
    );
  }
}

async function main(): Promise<void> {
  const env = await loadEnv();
  const config = await loadConfig();

  if (!env.SPOTIFY_CLIENT_ID) {
    throw new Error("SPOTIFY_CLIENT_ID が未設定です。");
  }

  if (!env.SPOTIFY_REDIRECT_URI) {
    throw new Error("SPOTIFY_REDIRECT_URI が未設定です。");
  }

  const accessToken = await getAccessToken(env);
  const user = await getCurrentUser(accessToken);
  console.log(`Authorized as: ${user.display_name ?? user.id}`);

  const uris: string[] = [];

  for (const trackQuery of config.tracks) {
    const track = await searchTrack(accessToken, trackQuery);
    if (!track) {
      console.log(`NOT FOUND: ${trackQuery}`);
      continue;
    }

    uris.push(track.uri);
    console.log(
      `FOUND: ${track.name} - ${track.artists.map((artist) => artist.name).join(", ")}`,
    );
  }

  if (uris.length === 0) {
    throw new Error("追加できる曲が1件も見つかりませんでした。");
  }

  const playlist = await createPlaylist(accessToken, config);
  console.log(
    `Created playlist: ${playlist.name} (${playlist.external_urls.spotify})`,
  );

  await addTracks(accessToken, playlist.id, uris);
  console.log(`Added ${uris.length} tracks.`);
  console.log(`Done: ${playlist.external_urls.spotify}`);
}

main().catch((error: unknown) => {
  console.error(getErrorMessage(error));
  process.exitCode = 1;
});
