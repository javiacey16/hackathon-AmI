// ui/preferences.js · Casillas «Sonidos que quiero» (sección 11.3). El humo aparece marcado y bloqueado.
import { getPrefs, setPref } from "../core/privacy.js";

export function initPreferences() {
  const prefs = getPrefs();
  for (const input of document.querySelectorAll("input[data-pref]")) {
    input.checked = !!prefs[input.dataset.pref];
    input.onchange = () => setPref(input.dataset.pref, input.checked);
  }
}
