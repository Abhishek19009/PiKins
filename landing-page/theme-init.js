(() => {
  const root = document.documentElement;
  const navigation = performance.getEntriesByType('navigation')[0];
  const reloading = navigation ? navigation.type === 'reload' : performance.navigation?.type === 1;
  if (reloading) {
    history.scrollRestoration = 'manual';
    history.replaceState(history.state, '', location.pathname + location.search);
    window.scrollTo(0, 0);
    window.addEventListener('DOMContentLoaded', () => window.scrollTo(0, 0), { once: true });
    window.addEventListener('pageshow', () => {
      window.scrollTo(0, 0);
      requestAnimationFrame(() => window.scrollTo(0, 0));
    }, { once: true });
    const restoreHistory = () => { history.scrollRestoration = 'auto'; };
    window.addEventListener('popstate', restoreHistory);
    window.addEventListener('pagehide', restoreHistory);
  }
  let saved;
  try { saved = localStorage.getItem('pikins-site-theme'); } catch {  }
  const valid = saved === 'light' || saved === 'dark';
  const theme = valid ? saved : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = theme;
})();
