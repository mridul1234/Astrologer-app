import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useState, type PropsWithChildren } from "react";
import { api } from "@/src/api";
import { registerPushToken, unregisterPushToken } from "@/src/push";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";

type User = {
  id: string; name: string; walletBalance: number; freeMinutesLeft: number; introOfferUsed: boolean;
  kundliProfile?: { id: string } | null;
};
type SessionContextValue = {
  user: User | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setToken: (token: string) => Promise<void>;
  logout: () => Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    const token = await SecureStore.getItemAsync("astrowalla_access_token");
    if (!token) { setUser(null); setLoading(false); return; }
    try { setUser(await api<User>("/api/mobile/me")); }
    catch (failure) {
      const status = (failure as { status?: number }).status;
      if (status === 401 || status === 404) {
        await SecureStore.deleteItemAsync("astrowalla_access_token");
        setUser(null);
      } else {
        setError("Could not connect to AstroWalla. Check your connection and try again.");
      }
    }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!user) return;
    let registering = false;
    let active = true;
    const register = async () => {
      if (!active || registering) return;
      registering = true;
      try { await registerPushToken("USER"); }
      catch { console.warn("Push registration unavailable; will retry when the app resumes."); }
      finally { registering = false; }
    };
    void register();
    const state = AppState.addEventListener("change", value => { if (value === "active") void register(); });
    const token = Notifications.addPushTokenListener(() => void register());
    return () => { active = false; state.remove(); token.remove(); };
  }, [user?.id]);
  const setToken = async (token: string) => { await SecureStore.setItemAsync("astrowalla_access_token", token); await refresh(); };
  const logout = async () => { await unregisterPushToken(); await SecureStore.deleteItemAsync("astrowalla_access_token"); setError(null); setUser(null); };
  return <SessionContext.Provider value={{ user, loading, error, refresh, setToken, logout }}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider");
  return context;
}
