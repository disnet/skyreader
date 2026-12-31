import { api } from '$lib/services/api';
import { cheapest, monthlyPrice, supporterPlans } from '$lib/utils/pricing';

let from = $state<string | null>(null);
let asked: Promise<void> | null = null;

/** The Supporter price for a limit's message, which reads fine without it. */
export const plansStore = {
  /** "$5 a month, billed yearly", once known. */
  get from() {
    return from;
  },
  load() {
    asked ??= api.getBillingProducts().then(
      ({ products }) => {
        const plans = supporterPlans(products);
        const plan = cheapest(plans.filter((p) => p.interval === 'year')) ?? cheapest(plans);
        if (!plan) return;
        from = `${monthlyPrice(plan)} a month${plan.interval === 'year' ? ', billed yearly' : ''}`;
      },
      () => {
        asked = null;
      }
    );
  },
};
