// Microsoft sign-in, entirely in the browser (MSAL, auth code flow with PKCE).
// Redirect flow rather than popups: popups are unreliable on iOS Safari.

import {
  PublicClientApplication,
  InteractionRequiredAuthError,
  type AccountInfo,
} from "@azure/msal-browser";

// Files.ReadWrite.AppFolder: Microsoft only lets the app see its own folder
// in OneDrive ("Apps/<app name>"), never the rest of the drive.
export const SCOPES = ["Files.ReadWrite.AppFolder", "User.Read"];

let msal: PublicClientApplication | null = null;

function redirectUri(): string {
  return new URL(import.meta.env.BASE_URL, window.location.origin).toString();
}

/**
 * A day after signing in, MSAL asks Microsoft for a new sign-in in a hidden frame, and Microsoft
 * answers by opening this app in that frame. Pass the answer on to the app around it, which would
 * otherwise wait ten seconds and give up. Returns whether this is such a frame.
 */
export async function answerFrame(): Promise<boolean> {
  if (window.parent === window || !/[#&](code|error)=/.test(location.hash)) return false;
  const { broadcastResponseToMainFrame } = await import("@azure/msal-browser/redirect-bridge");
  await broadcastResponseToMainFrame();
  return true;
}

/** Initialise MSAL and finish a sign-in redirect if we are coming back from one. */
export async function initAuth(clientId: string): Promise<AccountInfo | null> {
  msal = new PublicClientApplication({
    auth: {
      clientId,
      // "common" accepts work/school accounts and personal Microsoft accounts.
      authority: "https://login.microsoftonline.com/common",
      redirectUri: redirectUri(),
    },
    cache: { cacheLocation: "localStorage" },
  });
  await msal.initialize();

  const result = await msal.handleRedirectPromise();
  if (result?.account) msal.setActiveAccount(result.account);

  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0] ?? null;
  if (account) msal.setActiveAccount(account);
  return account;
}

export async function signIn(): Promise<void> {
  if (!msal) throw new Error("Auth not initialised");
  await msal.loginRedirect({ scopes: SCOPES, prompt: "select_account" });
}

export async function signOut(): Promise<void> {
  if (!msal) return;
  await msal.logoutRedirect({ postLogoutRedirectUri: redirectUri() });
}

let leaving: Promise<void> | null = null;

export async function getToken(): Promise<string> {
  if (!msal) throw new Error("Auth not initialised");
  const account = msal.getActiveAccount();
  if (!account) throw new Error("Not signed in");
  try {
    let res = await msal.acquireTokenSilent({ scopes: SCOPES, account });
    // MSAL reports success with an empty token when Microsoft's answer had none.
    if (!res.accessToken) res = await msal.acquireTokenSilent({ scopes: SCOPES, account, forceRefresh: true });
    if (!res.accessToken) throw new Error("Microsoft returned no OneDrive access token. Sign out in Settings, then sign in again.");
    return res.accessToken;
  } catch (err) {
    if (err instanceof InteractionRequiredAuthError) {
      // Several requests can find out at the same time: only the first one goes.
      await (leaving ??= msal.acquireTokenRedirect({ scopes: SCOPES, account }));
      // The page navigates away; this promise never resolves.
      return new Promise(() => {});
    }
    throw err;
  }
}
