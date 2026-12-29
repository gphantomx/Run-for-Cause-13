document.documentElement.classList.add('has-js');
const menuButton = document.querySelector('.menu-button');
if (menuButton) {
  menuButton.hidden = false;
  menuButton.addEventListener('click', () => {
    const open = document.getElementById('menu').classList.toggle('open');
    menuButton.setAttribute('aria-expanded', String(open));
  });
}
document.addEventListener('submit', (e) => {
  const text = e.target.dataset.confirm;
  if (text && !window.confirm(text)) e.preventDefault();
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch {
    b.previousElementSibling.select(); b.textContent = 'Press copy';
  }
});
// Story images: phones that can share files get a Share button. They are fetched early because
// a phone only opens its share sheet straight after a tap.
const shareButtons = document.querySelectorAll('[data-share]');
if (shareButtons.length && navigator.canShare?.({ files: [new File(['x'], 'x.png', { type: 'image/png' })] })) {
  const files = {};
  const load = (url) => (files[url] ??= fetch(url).then(async (r) => {
    if (!r.ok || r.redirected) throw new Error('not loaded');
    return new File([await r.blob()], `RFC13-${url.split('/').pop()}`, { type: 'image/png' });
  }));
  for (const b of shareButtons) {
    const urls = b.dataset.share.split(' ');
    Promise.all(urls.map(load)).then((ready) => {
      b.hidden = false;
      b.addEventListener('click', () => navigator.share({ files: ready }).catch(() => {}));
    }, () => {});
  }
}
// Waits for Razorpay's confirmation while a payment page is open.
const poll = document.body.dataset.poll;
if (poll) {
  let first;
  const check = async () => {
    if (!document.hidden) {
      try {
        const r = await fetch(poll);
        const type = r.headers.get('content-type') || '';
        if (r.redirected || !type.includes('json')) return void location.reload();
        const { status } = await r.json();
        first ??= document.querySelector('.badge')?.classList[1];
        if (status !== first) return void location.reload();
      } catch { /* offline: try again */ }
    }
    setTimeout(check, 3000);
  };
  setTimeout(check, 2000);
}
