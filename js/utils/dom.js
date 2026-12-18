export function $(selector, root = document) {
  return root.querySelector(selector);
}

export function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function setText(target, value) {
  const element = typeof target === 'string' ? $(target) : target;
  if (element) element.textContent = value ?? '';
}

export function initialsFrom(user) {
  const fullName = user?.user_metadata?.full_name?.trim();
  const source = fullName || user?.email || 'P';
  const words = source.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : source.slice(0, 2)).toUpperCase();
}

export function formatDate(value = new Date()) {
  if (value === null || value === undefined || value === '') return 'Not available';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Not available';
  return new Intl.DateTimeFormat('en-KE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}
