const region = () => document.getElementById('toast-region');

export function showToast(message, type = 'info', duration = 4200) {
  const host = region();
  if (!host) return;
  const item = document.createElement('div');
  item.className = `toast toast-${type}`;
  item.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const mark = document.createElement('span');
  mark.className = 'toast-mark';
  mark.textContent = type === 'success' ? '✓' : type === 'error' ? '!' : 'i';
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.textContent = '×';
  close.addEventListener('click', () => item.remove());
  item.append(mark, text, close);
  host.append(item);
  window.setTimeout(() => item.remove(), duration);
}
