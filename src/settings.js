import { rows, query } from './db.js';
import { dateOnly } from './util.js';

export const LEVELS = [8, 6, 4, 2, 1];
export const SENIOR_LEVEL = { 1: 2, 2: 4, 4: 6, 6: 8 };

export const PAGES = [
  ['about', 'About us'], ['contact', 'Contact us'], ['pricing', 'Pricing'],
  ['terms', 'Terms'], ['privacy', 'Privacy'], ['refunds', 'Refunds'],
];

// Text in [square brackets] still needs a real value. The admin overview lists what is left.
const defaults = {
  event_date: '2027-02-28',
  venue: 'Venue TBA',
  title_8: '', title_6: '', title_4: '', title_2: '', title_1: '',
  page_about: `RFC 13 is the thirteenth edition of Run for a Cause, organised by Street Cause.

Passes and donations are sold only through registered Street Cause volunteers. Every payment is made through Razorpay and is credited to the volunteer who helped the buyer.

[Add a short introduction to Street Cause and what RFC 13 raises money for.]`,
  page_contact: `For help with a pass, a receipt or a payment, contact us with your booking or receipt number.

Email: [Add contact email]

Phone: [Add contact phone]

Address: [Add registered address]`,
  page_pricing: `- RFC 13 pass: ₹100 per person
- Donation: ₹100 or more, in multiples of ₹100

Prices are in Indian rupees. One booking can include several passes and comes with one QR pass that shows how many people it admits.`,
  page_terms: `## Passes

Each pass admits one person to RFC 13. One booking has one QR pass showing the number of passes bought. Keep the QR private, because anyone who has it could use it.

## Donations

A donation is a voluntary contribution. The donor receives a thank-you receipt, which is not an entry pass and is not an 80G tax certificate.

## Payments

All payments are made through Razorpay. We do not accept cash, and volunteers never ask for payment to a personal UPI ID. A booking is valid only after Razorpay confirms the payment.

## Event details

The date and venue are printed on the pass. If they change, we will share the update using the contact details given at booking.

[Have these terms reviewed before launch.]`,
  page_privacy: `## What we collect

From buyers and donors: name, phone number and email. From volunteers: name, phone number, email and college. We do not collect any government ID.

## How we use it

We use buyer details to take the payment, send the pass or receipt and help with questions. We use volunteer details to run their account and issue their ID card.

## Who can see it

The volunteer who made a sale, their seniors and the RFC 13 administrators can see that sale. Razorpay processes payments under its own privacy policy. We do not see or store card or bank details.

## Questions and requests

To ask about, correct or delete your information, use the details on the Contact us page.

[Have this policy reviewed before launch, including how long records are kept.]`,
  page_refunds: `To ask about a refund, contact us with your booking or receipt number and the phone number used for the booking.

Approved refunds are made through Razorpay to the original payment method. Volunteers cannot give refunds in cash. Once a booking is fully refunded, its QR pass stops working.

[Add who is eligible for a refund, the last date to ask, and how many days it takes.]`,
  page_volunteer_terms: `- I will sell RFC 13 passes and collect donations only through this portal.
- I will never accept cash or take a payment to a personal UPI ID.
- I will enter each buyer's own name, phone and email correctly, and use them only for RFC 13.
- I will keep my password private and will not let anyone else use my account.
- I will use my ID card only for RFC 13 volunteering.
- I agree that my name, volunteer number, level, phone and senior's name appear on my ID card.`,
};

let cache = { ...defaults };
export async function loadSettings() {
  const saved = await rows('select key, value from settings');
  cache = { ...defaults, ...Object.fromEntries(saved.map((r) => [r.key, r.value])) };
}
export const setting = (key) => cache[key] ?? '';
export async function saveSettings(values) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in defaults)) continue;
    await query('insert into settings (key, value) values ($1,$2) on conflict (key) do update set value=excluded.value', [k, v]);
  }
  await loadSettings();
}

export const levelTitle = (level) => setting(`title_${level}`);
export const levelLabel = (level) => levelTitle(level) ? `L${level} · ${levelTitle(level)}` : `L${level}`;
export const eventDate = () => dateOnly(new Date(`${setting('event_date')}T00:00:00+05:30`));
