// Default unit prices for a price quote (editor + quote bot).
import { resolvePriceListEntry } from '@/lib/order-pricing';
import type { SalesCatalog } from '@/lib/quotes-server';

/** Default unit price for a product by customer type: business list → retail list → base price. */
export function defaultPrice(catalog: SalesCatalog, productId: string, customerType: string | null | undefined, qty: number): number {
  const p = catalog.products.find(x => x.id === productId);
  const type = customerType === 'עסקי - כמות' ? 'business_quantity'
    : customerType === 'עסקי' || customerType === 'עסקי - קבוע' ? 'business_fixed' : 'retail';
  const entry = resolvePriceListEntry(catalog.priceList, productId, type, qty)
    ?? resolvePriceListEntry(catalog.priceList, productId, 'retail', qty);
  return entry?.מחיר ?? p?.basePrice ?? 0;
}
