const form = document.getElementById('sale-form'), submit = document.getElementById('sale-submit');
const rupees = new Intl.NumberFormat('en-IN');
function update() {
  const type = form.elements.type.value;
  for (const el of form.querySelectorAll('[data-for]')) {
    const on = el.dataset.for === type;
    el.hidden = !on;
    const input = el.querySelector('input');
    input.disabled = !on; input.required = on;
  }
  const total = type === 'pass' ? Number(form.elements.quantity.value) * 100 : Number(form.elements.amount.value);
  submit.textContent = total > 0 ? `Collect ₹${rupees.format(total)}` : 'Continue to payment';
}
form.addEventListener('input', update);
form.addEventListener('submit', () => { submit.disabled = true; });
window.addEventListener('pageshow', () => { submit.disabled = false; update(); });
update();
