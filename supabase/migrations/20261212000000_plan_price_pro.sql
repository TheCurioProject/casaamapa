-- Official price of Pro; Esencial stays at 939.60. price_minor is the total the
-- customer pays each month, in cents (src/lib/cala/plans.ts and the Stripe prices
-- must match).
--   Esencial    810.00 + 129.60 =   939.60
--   Pro       1,620.00 + 259.20 = 1,879.20
update public.plans set price_minor = 187920 where key = 'pro';
