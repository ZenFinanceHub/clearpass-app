import { Redirect } from 'expo-router';

/**
 * /profile: a direct link people guess for the Profile tab. The tab keeps the
 * `settings` file (src/nav/routeMap.ts TAB_ROUTE), so send them there. Same
 * with ui_v2 off, where the tab is labelled Settings. Listed in
 * REDIRECT_ROUTES (src/nav/routeMap.ts).
 */
export default function ProfileRedirect() {
  return <Redirect href="/(tabs)/settings" />;
}
