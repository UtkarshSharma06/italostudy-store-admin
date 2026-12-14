import { format } from 'date-fns';

export interface InvoiceProductRef {
    id?: string;
    title?: string;
    type?: string;
    is_bundle?: boolean;
    bundle_items?: string[];
}

export interface InvoiceOrderItem {
    id?: string;
    quantity: number;
    unit_price: number;
    product?: InvoiceProductRef | null;
}

export interface InvoiceInput {
    id: string;
    created_at: string;
    subtotal?: number | null;
    tax_amount?: number | null;
    discount_amount?: number | null;
    total_amount: number;
    currency?: string | null;
    regional_amount?: number | null;
    regional_currency?: string | null;
    payment_method?: string | null;
    shipping_address?: any;
    order_items?: InvoiceOrderItem[];
    bundleProducts?: Record<string, InvoiceProductRef>;
    is_plan_order?: boolean;
    plan_id?: string;
    plan_name?: string;
    plan_expiry_date?: string | null;
    included_products?: InvoiceProductRef[];
    customer: {
        name: string;
        email?: string | null;
        phone?: string | null;
    };
}

function escapeHtml(val: unknown): string {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const CURRENCY_SYMBOLS: Record<string, string> = {
    EUR: '€',
    INR: '₹',
    USD: '$',
    GBP: '£',
    TRY: '₺',
    BDT: '৳',
    PKR: 'PKR ',
    AED: 'AED ',
    SAR: 'SAR ',
    CAD: 'CA$',
    AUD: 'A$',
};

export function formatInvoiceMoney(amount: number | string | null | undefined, currency?: string | null): string {
    const code = (currency || 'EUR').toUpperCase();
    const num = Number(amount || 0);
    const symbol = CURRENCY_SYMBOLS[code] ?? `${code} `;
    const formatted = num.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    return `${symbol}${formatted}`;
}

export function buildStoreInvoiceHtml(order: InvoiceInput, originUrl?: string): string {
    const baseCurrency = (order.currency || 'EUR').toUpperCase();
    const shortId = order.id.replace(/^GP-/i, '').split('-')[0].toUpperCase();
    const displayOrderNumber = order.is_plan_order ? `GP-${shortId}` : shortId;
    const issuedDate = format(new Date(order.created_at), 'MMMM dd, yyyy');
    const origin = originUrl || (typeof window !== 'undefined' ? window.location.origin : '');

    let itemRowsHtml = '';

    if (order.is_plan_order) {
        const planTitle = order.plan_name || 'Global Plus';
        const included = order.included_products || [];
        const unitPriceNum = Number(order.total_amount || 0);

        itemRowsHtml += `
            <tr>
                <td style="padding:16px 0;border-bottom:1px solid #f1f5f9">
                    <div style="font-weight:800;color:#0f172a;font-size:15px">${escapeHtml(planTitle)} — Plan Purchase</div>
                    <div style="font-size:11px;color:#b45309;margin-top:4px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em">
                        GLOBAL PLUS PASS · ALL-ACCESS DIGITAL SUBSCRIPTION
                    </div>
                </td>
                <td style="padding:16px 8px;border-bottom:1px solid #f1f5f9;text-align:center;font-weight:600;color:#64748b">1</td>
                <td style="padding:16px 8px;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:600;color:#64748b">${formatInvoiceMoney(unitPriceNum, baseCurrency)}</td>
                <td style="padding:16px 0;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:800;color:#0f172a">${formatInvoiceMoney(unitPriceNum, baseCurrency)}</td>
            </tr>
        `;

        if (included.length > 0) {
            itemRowsHtml += `
                <tr>
                    <td colspan="4" style="padding:12px 12px 6px 12px;background:#fffbeb;border-bottom:1px solid #fef3c7;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.12em;color:#b45309">
                        Included in ${escapeHtml(planTitle)} (${included.length} ${included.length === 1 ? 'Book' : 'Books'})
                    </td>
                </tr>
            `;

            included.forEach((book) => {
                itemRowsHtml += `
                    <tr>
                        <td style="padding:11px 0 11px 16px;border-bottom:1px solid #f1f5f9">
                            <div style="font-weight:600;color:#1e293b;font-size:13px">• ${escapeHtml(book.title || 'Digital Resource')}</div>
                            <div style="font-size:10px;color:#059669;margin-top:2px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em">
                                Included with ${escapeHtml(planTitle)} · Digital Access
                            </div>
                        </td>
                        <td style="padding:11px 8px;border-bottom:1px solid #f1f5f9;text-align:center;font-weight:600;color:#64748b">1</td>
                        <td style="padding:11px 8px;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:600;color:#64748b">${formatInvoiceMoney(0, baseCurrency)}</td>
                        <td style="padding:11px 0;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:800;color:#059669">INCLUDED</td>
                    </tr>
                `;
            });
        }
    } else {
        const items = order.order_items || [];
        itemRowsHtml = items
            .map((item) => {
                const qty = Number(item.quantity || 1);
                const unitPrice = Number(item.unit_price || 0);
                const prodTitle = item.product?.title || 'Product';
                const prodType = item.product?.type === 'physical' ? 'Physical Shipment' : 'Digital Access';
                let rows = `
                    <tr>
                        <td style="padding:16px 0;border-bottom:1px solid #f1f5f9">
                            <div style="font-weight:700;color:#0f172a;font-size:14px">${escapeHtml(prodTitle)}</div>
                            <div style="font-size:11px;color:#94a3b8;margin-top:2px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em">
                                ${prodType}
                            </div>
                        </td>
                        <td style="padding:16px 8px;border-bottom:1px solid #f1f5f9;text-align:center;font-weight:600;color:#64748b">${qty}</td>
                        <td style="padding:16px 8px;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:600;color:#64748b">${formatInvoiceMoney(unitPrice, baseCurrency)}</td>
                        <td style="padding:16px 0;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:800;color:#0f172a">${formatInvoiceMoney(unitPrice * qty, baseCurrency)}</td>
                    </tr>
                `;

                if (item.product?.is_bundle && Array.isArray(item.product.bundle_items) && order.bundleProducts) {
                    item.product.bundle_items.forEach((cid) => {
                        const child = order.bundleProducts?.[cid];
                        if (!child) return;
                        rows += `
                            <tr>
                                <td style="padding:8px 0 8px 18px;border-bottom:1px solid #f8fafc">
                                    <div style="font-weight:600;color:#475569;font-size:12px">↳ ${escapeHtml(child.title || 'Bundle Book')}</div>
                                    <div style="font-size:10px;color:#94a3b8;font-weight:600;text-transform:uppercase;letter-spacing:0.04em">Included in Bundle</div>
                                </td>
                                <td style="padding:8px;border-bottom:1px solid #f8fafc;text-align:center;color:#94a3b8;font-size:12px">${qty}</td>
                                <td style="padding:8px;border-bottom:1px solid #f8fafc;text-align:right;color:#94a3b8;font-size:12px">—</td>
                                <td style="padding:8px 0;border-bottom:1px solid #f8fafc;text-align:right;color:#059669;font-weight:700;font-size:11px">INCLUDED</td>
                            </tr>
                        `;
                    });
                }

                return rows;
            })
            .join('');
    }

    const subtotalVal = Number(order.subtotal ?? order.total_amount ?? 0);
    const taxVal = Number(order.tax_amount ?? 0);
    const discountVal = Number(order.discount_amount ?? 0);
    const totalVal = Number(order.total_amount ?? 0);

    const hasDifferentRegionalPaid =
        Boolean(order.regional_currency) &&
        order.regional_amount != null &&
        String(order.regional_currency).toUpperCase() !== baseCurrency;

    const hasShipping =
        !order.is_plan_order &&
        order.shipping_address &&
        typeof order.shipping_address === 'object' &&
        Boolean(order.shipping_address.address);

    const validUntilLine =
        order.is_plan_order && order.plan_expiry_date && !isNaN(Date.parse(order.plan_expiry_date))
            ? `<p>Valid Until: ${escapeHtml(format(new Date(order.plan_expiry_date), 'MMMM dd, yyyy'))}</p>`
            : '';

    return `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Invoice #${escapeHtml(displayOrderNumber)} - ITALOSTUDY PRIVATE LIMITED</title>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;800&family=Inter:wght@400;500;600;700;800&display=swap');
        body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
            margin: 0;
            padding: 0;
            color: #0f172a;
            line-height: 1.5;
            background: #f8fafc;
        }
        .print-toolbar {
            max-width: 800px;
            margin: 20px auto 0;
            display: flex;
            justify-content: flex-end;
        }
        .print-btn {
            background: #0f172a;
            color: #fff;
            border: none;
            border-radius: 10px;
            padding: 10px 18px;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            letter-spacing: 0.05em;
            text-transform: uppercase;
        }
        .invoice-wrapper {
            max-width: 800px;
            margin: 20px auto 40px;
            background: #fff;
            padding: 56px;
            border-radius: 24px;
            box-shadow: 0 10px 30px rgba(0,0,0,0.04);
            border: 1px solid #f1f5f9;
            position: relative;
        }
        .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 44px; gap: 24px; }
        .brand { display: flex; flex-direction: column; gap: 8px; }
        .brand-top { display: flex; align-items: center; gap: 12px; }
        .brand-logo { height: 42px; width: auto; object-fit: contain; }
        .brand-divider { width: 2px; height: 24px; background: #e2e8f0; }
        .brand-text { font-family: 'Outfit', sans-serif; font-weight: 800; text-transform: uppercase; letter-spacing: 0.22em; font-size: 13px; color: #0f172a; }
        .company-legal { font-size: 12px; font-weight: 800; letter-spacing: 0.06em; color: #0f172a; text-transform: uppercase; }
        .company-sub { font-size: 11px; color: #64748b; font-weight: 500; }
        .invoice-meta { text-align: right; }
        .invoice-title { font-family: 'Outfit', sans-serif; font-weight: 800; font-size: 32px; margin: 0; line-height: 1; color: #0f172a; }
        .invoice-id { font-family: monospace; color: #475569; font-size: 13px; margin: 10px 0 6px; font-weight: 700; background: #f1f5f9; padding: 4px 12px; border-radius: 8px; display: inline-block; }

        .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; margin-bottom: 42px; padding-top: 28px; border-top: 1px solid #f1f5f9; }
        .meta-box h4 { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.18em; color: #94a3b8; margin: 0 0 10px 0; }
        .meta-box p { margin: 2px 0; font-size: 13px; font-weight: 600; color: #334155; }
        .meta-box strong { color: #0f172a; font-weight: 700; }

        table { width: 100%; border-collapse: collapse; margin-bottom: 34px; }
        th { text-align: left; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.15em; color: #94a3b8; padding-bottom: 12px; border-bottom: 2px solid #0f172a; }

        .total-section { margin-left: auto; width: 340px; background: #f8fafc; padding: 24px; border-radius: 20px; border: 1px solid #f1f5f9; }
        .total-row { display: flex; justify-content: space-between; padding: 7px 0; font-size: 13px; font-weight: 600; color: #64748b; }
        .total-row.grand { padding-top: 14px; border-top: 2px solid #e2e8f0; margin-top: 10px; align-items: center; }
        .total-row.grand > span:last-child { font-family: 'Outfit', sans-serif; font-weight: 800; font-size: 26px; color: #0f172a; }
        .total-row.discount { color: #10b981; }

        .footer { margin-top: 48px; text-align: center; border-top: 1px solid #f1f5f9; padding-top: 24px; }
        .support-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px 18px; margin: 28px 0 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
        .support-box-title { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.14em; color: #64748b; }
        .support-box-value { font-size: 13px; font-weight: 700; color: #0f172a; }
        .footer p { font-size: 11px; color: #64748b; font-weight: 500; margin: 4px 0; }
        .footer .legal-line { font-weight: 800; color: #0f172a; letter-spacing: 0.04em; text-transform: uppercase; margin-top: 8px; }

        @media print {
            body { background: #fff; }
            .print-toolbar { display: none !important; }
            .invoice-wrapper { margin: 0; box-shadow: none; border: none; padding: 12px; }
            .total-section { background: #fff !important; border: 1px solid #e2e8f0; }
        }
    </style>
</head>
<body>
    <div class="print-toolbar">
        <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
    </div>
    <div class="invoice-wrapper">
        <div class="header">
            <div class="brand">
                <div class="brand-top">
                    <img src="${escapeHtml(origin)}/logo.webp" class="brand-logo" alt="ItaloStudy" onerror="this.style.display='none'">
                    <div class="brand-divider"></div>
                    <span class="brand-text">Store</span>
                </div>
                <div class="company-legal">ITALOSTUDY PRIVATE LIMITED</div>
                <div class="company-sub">Official Store & Digital Learning Platform · info@italostudy.com</div>
            </div>
            <div class="invoice-meta">
                <h1 class="invoice-title">INVOICE</h1>
                <p class="invoice-id">#${escapeHtml(displayOrderNumber)}</p>
                <p style="font-size:13px; font-weight:700; color:#64748b; margin-top:4px;">
                    Issued on ${escapeHtml(issuedDate)}
                </p>
            </div>
        </div>

        <div class="meta-grid">
            <div class="meta-box">
                <h4>Billed To</h4>
                <p><strong>${escapeHtml(order.customer.name || 'Valued Customer')}</strong></p>
                ${order.customer.email ? `<p>${escapeHtml(order.customer.email)}</p>` : ''}
                ${order.customer.phone ? `<p>${escapeHtml(order.customer.phone)}</p>` : ''}
            </div>
            ${hasShipping ? `
            <div class="meta-box">
                <h4>Shipping Address</h4>
                <p><strong>${escapeHtml(order.shipping_address.name || order.customer.name)}</strong></p>
                <p>${escapeHtml(order.shipping_address.address)}</p>
                <p>${escapeHtml(order.shipping_address.city || '')}, ${escapeHtml(order.shipping_address.country || '')}</p>
                ${order.shipping_address.pincode ? `<p>PIN: ${escapeHtml(order.shipping_address.pincode)}</p>` : ''}
            </div>
            ` : `
            <div class="meta-box">
                <h4>Order Details</h4>
                <p><strong>${order.is_plan_order ? `${escapeHtml(order.plan_name || 'Global Plus')} Pass Order` : 'Digital Access Order'}</strong></p>
                <p>Fulfillment: ${order.is_plan_order ? 'Instant Pass Activation' : 'Instant'}</p>
                <p>Payment: ${escapeHtml(order.payment_method || 'Secure Gateway')}</p>
                ${validUntilLine}
            </div>
            `}
        </div>

        <table>
            <thead>
                <tr>
                    <th>Description</th>
                    <th style="text-align:center">Qty</th>
                    <th style="text-align:right">Unit Price</th>
                    <th style="text-align:right">Amount</th>
                </tr>
            </thead>
            <tbody>
                ${itemRowsHtml}
            </tbody>
        </table>

        <div class="total-section">
            <div class="total-row">
                <span>Subtotal</span>
                <span>${formatInvoiceMoney(subtotalVal, baseCurrency)}</span>
            </div>
            <div class="total-row">
                <span>Tax (GST)</span>
                <span>${formatInvoiceMoney(taxVal, baseCurrency)}</span>
            </div>
            ${discountVal > 0 ? `
            <div class="total-row discount">
                <span>Coupon Discount</span>
                <span>- ${formatInvoiceMoney(discountVal, baseCurrency)}</span>
            </div>
            ` : ''}
            <div class="total-row grand">
                <div style="display:flex; flex-direction:column">
                    <span style="font-weight:800; color:#0f172a; text-transform:uppercase; letter-spacing:0.1em; font-size:11px">Total Amount</span>
                    <span style="font-size:9px; font-weight:700; color:#94a3b8; margin-top:2px; text-transform:uppercase; letter-spacing:0.05em">Paid in Full</span>
                </div>
                <span>${formatInvoiceMoney(totalVal, baseCurrency)}</span>
            </div>
            ${hasDifferentRegionalPaid ? `
            <div class="total-row" style="padding-top:10px;border-top:1px dashed #cbd5e1;margin-top:8px;font-size:11px;color:#475569">
                <span>Charged (${escapeHtml(String(order.regional_currency).toUpperCase())})</span>
                <span>${formatInvoiceMoney(order.regional_amount, order.regional_currency)}</span>
            </div>
            ` : ''}
        </div>

        <div class="support-box">
            <div>
                <div class="support-box-title">Contact Support</div>
                <div class="support-box-value">Need help with your order or invoice? Email info@italostudy.com</div>
            </div>
            <div style="font-size:12px; font-weight:700; color:#4f46e5;">info@italostudy.com</div>
        </div>

        <div class="footer">
            <p class="legal-line">ITALOSTUDY PRIVATE LIMITED</p>
            <p>Thank you for your purchase from ItaloStudy Store (operated by ITALOSTUDY PRIVATE LIMITED).</p>
            <p>This is a computer generated invoice and does not require a physical signature.</p>
            <p>© ${new Date().getFullYear()} ITALOSTUDY PRIVATE LIMITED · info@italostudy.com</p>
        </div>
    </div>

    <script>
        window.onload = function() {
            setTimeout(function() {
                window.print();
            }, 600);
        };
    </script>
</body>
</html>`;
}

export function downloadStoreInvoice(order: InvoiceInput): void {
    const html = buildStoreInvoiceHtml(order);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (w) {
        w.onload = () => {
            setTimeout(() => {
                try { w.print(); } catch { /* ignore */ }
            }, 400);
        };
    }
}
