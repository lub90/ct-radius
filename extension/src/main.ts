// Adapted from ct-pass-store extension/src/main.ts
import 'ct-extension-utils/theme.css';
import { createApp } from 'vue';
import App from './App.vue';
import { createServices, provideServices } from './app/services';
import { startDemo } from './dev/services';
import { createAppI18n, pickLanguage } from './i18n';
import { createAppRouter } from './router';

const language = pickLanguage(navigator.languages);
// Demo mode is the default of `npm run dev`; every production build uses the real systems.
// The condition must stay literal here: Vite replaces it with `false` in a build, which drops `dev/` from the bundle.
async function start(): Promise<void> {
    const services = import.meta.env.DEV && import.meta.env.MODE !== 'real' ? await startDemo(language) : createServices(language);
    const app = createApp(App).use(createAppI18n(services.language)).use(createAppRouter());
    provideServices(services, app);
    app.mount('#app');
}

void start();
