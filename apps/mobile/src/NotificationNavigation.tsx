import { useEffect, useRef, useState } from "react";
import { router, usePathname, useRootNavigationState } from "expo-router";
import * as Notifications from "expo-notifications";
import { useSession } from "@/src/session";
import { notificationRoute } from "@/src/notification-route";

export function NotificationNavigation() {
  const { user, loading } = useSession();
  const navigation = useRootNavigationState();
  const pathname = usePathname();
  const [response, setResponse] = useState<Notifications.NotificationResponse | null>(null);
  const handled = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    let received = false;
    const subscription = Notifications.addNotificationResponseReceivedListener(value => {
      received = true;
      setResponse(value);
    });
    void Notifications.getLastNotificationResponseAsync().then(value => {
      if (active && !received) setResponse(value);
    }).catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    // Let login, onboarding and the initial redirect finish before routing a cold-start tap.
    if (!response || loading || !user || !navigation?.key || ["/", "/login", "/onboarding"].includes(pathname)) return;
    const id = response.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    if (response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      const destination = notificationRoute(response.notification.request.content.data);
      router.push(destination);
    }
    void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    setResponse(null);
  }, [response, loading, user?.id, navigation?.key, pathname]);

  return null;
}
