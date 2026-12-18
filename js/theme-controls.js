/* Shared colour-theme controller for the dashboard, public customer portal and pairing pages. */
(() => {
  const KEY = 'printkiosk-theme';
  const root = document.documentElement;
  const readSaved = () => {
    try {
      const value = localStorage.getItem(KEY);
      if (value === 'light' || value === 'dark') return value;
    } catch (_) { /* Storage can be disabled in private browsing. */ }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  };

  const syncControls = (theme) => {
    const nextLabel = theme === 'dark' ? 'Light mode' : 'Dark mode';
    document.querySelectorAll('[data-theme-toggle], #theme-toggle, #auth-theme-toggle').forEach((button) => {
      const use = button.querySelector('use');
      if (use) use.setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
      else button.textContent = nextLabel;
      button.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
      button.setAttribute('aria-pressed', String(theme === 'dark'));
      button.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#0b151f' : '#10243a';
  };

  const apply = (theme, persist = true) => {
    const selected = theme === 'dark' ? 'dark' : 'light';
    root.dataset.theme = selected;
    if (persist) {
      try { localStorage.setItem(KEY, selected); } catch (_) { /* The current page still changes theme. */ }
    }
    syncControls(selected);
    document.dispatchEvent(new CustomEvent('printkiosk:themechange', { detail: { theme: selected } }));
  };

  // Apply before listeners so every entry page starts with the same saved preference.
  apply(root.dataset.theme || readSaved(), false);

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-toggle], #theme-toggle, #auth-theme-toggle');
    if (!button) return;
    event.preventDefault();
    apply(root.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  window.addEventListener('storage', (event) => {
    if (event.key === KEY && (event.newValue === 'light' || event.newValue === 'dark')) {
      apply(event.newValue, false);
    }
  });

  window.PrintKioskTheme = Object.freeze({
    get: () => root.dataset.theme || 'light',
    set: (theme) => apply(theme, true),
    toggle: () => apply(root.dataset.theme === 'dark' ? 'light' : 'dark')
  });
})();
