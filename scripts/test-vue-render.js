import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createPinia } from 'pinia';

// Mock browser globals
globalThis.window = { matchMedia: () => ({ matches: false }), location: { href: '' } };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

async function testComponent() {
  try {
    const Component = (await import('../src/web/dist/assets/AiProviderView-CDYG1rR0.js')).default;
    const app = createSSRApp({
      render: () => h(Component)
    });
    app.use(createPinia());
    const html = await renderToString(app);
    console.log('RENDER SUCCESS! HTML snippet:');
    console.log(html.slice(0, 500));
  } catch (err) {
    console.error('RENDER ERROR CAUGHT:');
    console.error(err);
  }
}

testComponent();
