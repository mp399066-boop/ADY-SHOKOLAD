// Server-only: loads chosen orders of ONE customer with everything the orders
// summary and the combined invoice need. Orders that belong to somebody else
// are never returned — the caller compares the count.
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import type { SummaryOrder } from '@/lib/combined-invoice';

type DB = ReturnType<typeof createAdminClient>;

export const orderIdsSchema = (max: number) => z
  .array(z.string().uuid('מזהה הזמנה לא תקין'))
  .min(1, 'יש לבחור לפחות הזמנה אחת')
  .max(max, `אפשר לבחור עד ${max} הזמנות בבת אחת`)
  .transform(ids => [...new Set(ids)]);

export const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

const CHUNK = 50;
const FIELDS = `
  id, מספר_הזמנה, תאריך_הזמנה, תאריך_אספקה, סטטוס_הזמנה, סוג_הזמנה, סוג_אספקה,
  שם_מקבל, עיר, דמי_משלוח, סכום_הנחה, זיכוי_בשימוש, סך_הכל_לתשלום,
  מוצרים_בהזמנה(
    סוג_שורה, גודל_מארז, כמות, מחיר_ליחידה, סהכ, שם_פריט_מותאם, נמען_id, סדר_תצוגה,
    מוצרים_למכירה(שם_מוצר),
    בחירת_פטיפורים_בהזמנה(כמות, סוגי_פטיפורים(שם_פטיפור))
  ),
  נמעני_הזמנה(id, שם_נמען, עיר, סדר_תצוגה)
`;

export async function loadCustomerOrders(
  supabase: DB,
  customerId: string,
  ids: string[],
): Promise<{ orders: SummaryOrder[]; error: { code?: string; message: string } | null }> {
  const orders: SummaryOrder[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from('הזמנות')
      .select(FIELDS)
      .eq('לקוח_id', customerId)
      .in('id', ids.slice(i, i + CHUNK))
      .order('סדר_תצוגה', { referencedTable: 'מוצרים_בהזמנה', ascending: true })
      .order('סדר_תצוגה', { referencedTable: 'נמעני_הזמנה', ascending: true });
    if (error) return { orders: [], error };
    orders.push(...((data ?? []) as unknown as SummaryOrder[]));
  }
  return { orders, error: null };
}
