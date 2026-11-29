-- New plan prices: price_minor is the total the customer pays each month, in
-- cents (src/lib/cala/plans.ts and the Stripe prices must match).
--   Esencial    810.00 + 129.60 =   939.60
--   Pro       1,188.00 + 190.08 = 1,378.08
update public.plans set price_minor = 93960 where key = 'esencial';
update public.plans set price_minor = 137808 where key = 'pro';
