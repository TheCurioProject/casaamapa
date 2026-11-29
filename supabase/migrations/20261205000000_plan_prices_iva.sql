-- Plan prices now add 16% IVA on top: price_minor is the total the customer pays
-- each month, in cents (src/lib/cala/plans.ts and the Stripe prices must match).
--   Esencial  799.00 + 127.84 =   926.84
--   Pro     1,100.00 + 176.00 = 1,276.00
update public.plans set price_minor = 92684 where key = 'esencial';
update public.plans set price_minor = 127600 where key = 'pro';
comment on column public.plans.price_minor is 'Monthly total in cents, 16% IVA included.';
