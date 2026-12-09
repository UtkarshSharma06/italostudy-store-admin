// @ts-ignore
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
// @ts-ignore
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'
// @ts-ignore
import { PDFDocument, rgb, degrees, StandardFonts } from 'https://esm.sh/pdf-lib@1.17.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Document-Title, X-Watermark-Label, X-Order-Ref, X-Pdf-Watermarked, Content-Type',
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  })
}

function toPdfSafeAscii(str: string): string {
  return (str || '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim()
}

function parseSupabaseStorageRef(rawUrl: string): { bucket: string; objectPath: string } | null {
  const trimmed = rawUrl.trim()

  const supaMatch = trimmed.match(/\/storage\/v1\/object\/(?:public\/|authenticated\/|sign\/)?([^/?]+)\/(.+?)(?:\?.*)?$/i)
  if (supaMatch) {
    return {
      bucket: decodeURIComponent(supaMatch[1]),
      objectPath: decodeURIComponent(supaMatch[2]),
    }
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return null
  }

  // @ts-ignore
  const defaultBucket = Deno.env.get('STORE_PDF_BUCKET') || 'cent-s book'
  if (/\.pdf(\?.*)?$/i.test(trimmed) || trimmed.startsWith(`${defaultBucket}/`)) {
    const clean = trimmed.replace(/^\/+/, '')
    const slashIdx = clean.indexOf('/')
    if (slashIdx > 0) {
      return {
        bucket: clean.slice(0, slashIdx),
        objectPath: clean.slice(slashIdx + 1),
      }
    }
    return { bucket: defaultBucket, objectPath: clean }
  }

  return null
}

async function applyForensicWatermark(
  pdfBytes: Uint8Array,
  primaryLine: string,
  secondaryLine: string
): Promise<{ bytes: Uint8Array; watermarked: boolean }> {
  // Guard isolate memory for unusually large PDFs (> 45 MB); canvas reader still watermarks visually
  if (pdfBytes.byteLength > 45 * 1024 * 1024) {
    return { bytes: pdfBytes, watermarked: false }
  }

  const safeLine1 = toPdfSafeAscii(primaryLine)
  const safeLine2 = toPdfSafeAscii(secondaryLine)

  try {
    const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true })
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const pages = pdfDoc.getPages()

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]
      const { width, height } = page.getSize()

      // Scale diagonal text cleanly so email + phone always fit inside the page without clipping
      const maxDiagWidth = Math.hypot(width, height) * 0.56
      const baseWidth = font.widthOfTextAtSize(safeLine1, 12)
      const diagSize = Math.max(8, Math.min(12.5, 12 * (maxDiagWidth / Math.max(1, baseWidth))))

      page.drawText(safeLine1, {
        x: Math.max(28, width * 0.14),
        y: height * 0.28,
        size: diagSize,
        font,
        color: rgb(0.28, 0.32, 0.42),
        opacity: 0.16,
        rotate: degrees(34),
      })

      if (safeLine2) {
        page.drawText(safeLine2, {
          x: Math.max(28, width * 0.14) + 14,
          y: height * 0.28 - 20,
          size: Math.max(7.5, diagSize - 1.5),
          font,
          color: rgb(0.28, 0.32, 0.42),
          opacity: 0.14,
          rotate: degrees(34),
        })
      }

      // Footer stamp scaled to page width
      const footerText = `${safeLine1}${safeLine2 ? ` | ${safeLine2}` : ''} | Page ${i + 1}`
      const maxFooterW = width - 48
      const rawFooterW = font.widthOfTextAtSize(footerText, 7.5)
      const footerSize = Math.max(5.5, Math.min(7.5, 7.5 * (maxFooterW / Math.max(1, rawFooterW))))

      page.drawText(footerText, {
        x: 24,
        y: 12,
        size: footerSize,
        font,
        color: rgb(0.35, 0.38, 0.45),
        opacity: 0.42,
      })
    }

    return { bytes: await pdfDoc.save({ useObjectStreams: true }), watermarked: true }
  } catch (wmErr) {
    console.warn('PDF watermark skipped (serving clean bytes with canvas overlay):', wmErr)
    return { bytes: pdfBytes, watermarked: false }
  }
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseClient = createClient(
      // @ts-ignore
      Deno.env.get('SUPABASE_URL') ?? '',
      // @ts-ignore
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    // 1. Authenticate caller JWT
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return jsonResponse({ error: 'Unauthorized - Missing Authorization header' }, 401)

    const token = authHeader.replace('Bearer ', '')
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser(token)

    if (userError || !user) {
      console.error('Auth Error:', userError?.message)
      return jsonResponse({ error: 'Unauthorized' }, 401)
    }

    // 2. Parse product_id + optional clicked order_id
    const { product_id, order_id: requestedOrderId } = await req.json()
    if (!product_id) return jsonResponse({ error: 'Product ID required' }, 400)

    // 3. Verify Purchase (match requested order_id if owned & paid/delivered, else latest qualifying order)
    let orderId = ''
    let orderShippingAddress: any = null
    let hasAccess = false

    let directQuery = supabaseClient
      .from('store_order_items')
      .select('id, store_orders!inner(id, status, user_id, shipping_address, created_at)')
      .eq('product_id', product_id)
      .eq('store_orders.user_id', user.id)
      .in('store_orders.status', ['paid', 'delivered'])

    if (requestedOrderId) {
      directQuery = directQuery.eq('store_orders.id', requestedOrderId)
    }

    const { data: directItems } = await directQuery
    const sortedDirect = (directItems || []).sort((a: any, b: any) =>
      new Date(b.store_orders?.created_at || 0).getTime() - new Date(a.store_orders?.created_at || 0).getTime()
    )

    if (sortedDirect.length > 0) {
      hasAccess = true
      orderId = (sortedDirect[0] as any).store_orders?.id || ''
      orderShippingAddress = (sortedDirect[0] as any).store_orders?.shipping_address || null
    }

    if (!hasAccess) {
      let bundleQuery = supabaseClient
        .from('store_order_items')
        .select(`
          id,
          store_orders!inner(id, status, user_id, shipping_address, created_at),
          store_products!inner(is_bundle, bundle_items)
        `)
        .eq('store_orders.user_id', user.id)
        .in('store_orders.status', ['paid', 'delivered'])
        .eq('store_products.is_bundle', true)
        .contains('store_products.bundle_items', [product_id])

      if (requestedOrderId) {
        bundleQuery = bundleQuery.eq('store_orders.id', requestedOrderId)
      }

      const { data: bundleItems } = await bundleQuery
      const sortedBundle = (bundleItems || []).sort((a: any, b: any) =>
        new Date(b.store_orders?.created_at || 0).getTime() - new Date(a.store_orders?.created_at || 0).getTime()
      )

      if (sortedBundle.length > 0) {
        hasAccess = true
        orderId = (sortedBundle[0] as any).store_orders?.id || ''
        orderShippingAddress = (sortedBundle[0] as any).store_orders?.shipping_address || null
      }
    }

    // Fetch exact user profile (email, name, phone_number)
    const { data: userProfile } = await supabaseClient
      .from('profiles')
      .select('email, first_name, last_name, display_name, phone_number, role')
      .eq('id', user.id)
      .maybeSingle()

    if (!hasAccess && userProfile && ['admin', 'sub_admin'].includes(userProfile.role)) {
      hasAccess = true
      orderId = 'ADMIN-PREVIEW'
    }

    if (!hasAccess) {
      return jsonResponse({ error: 'No valid purchase found for this product.' }, 403)
    }

    // 4. Lookup product resource path
    const { data: product, error: productError } = await supabaseClient
      .from('store_products')
      .select('download_url, title')
      .eq('id', product_id)
      .single()

    if (productError || !product?.download_url) {
      return jsonResponse({ error: 'Product resource configuration missing.' }, 404)
    }

    // 5. Optional anti-sharing IP rate check + audit log
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('cf-connecting-ip') ||
      'unknown'
    const userAgent = req.headers.get('user-agent') || ''

    try {
      const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const { data: recentLogs } = await supabaseClient
        .from('store_access_logs')
        .select('ip_address')
        .eq('user_id', user.id)
        .eq('product_id', product_id)
        .gte('created_at', sinceIso)

      if (recentLogs && clientIp !== 'unknown') {
        const distinctIps = new Set(recentLogs.map((r: any) => r.ip_address).filter(Boolean))
        if (!distinctIps.has(clientIp) && distinctIps.size >= 8 && orderId !== 'ADMIN-PREVIEW') {
          return jsonResponse({ error: 'Suspicious sharing activity detected on this book (too many locations).' }, 403)
        }
      }

      await supabaseClient.from('store_access_logs').insert({
        user_id: user.id,
        product_id,
        order_id: orderId || null,
        ip_address: clientIp,
        user_agent: userAgent.slice(0, 300),
      })
    } catch {
      // store_access_logs table is optional
    }

    // 6. Stream PDF directly from private Supabase Storage with verified user email + phone + order watermark
    const storageRef = parseSupabaseStorageRef(product.download_url)
    if (storageRef) {
      const { data: fileBlob, error: downloadError } = await supabaseClient.storage
        .from(storageRef.bucket)
        .download(storageRef.objectPath)

      if (downloadError || !fileBlob) {
        console.error('Supabase Storage download failed:', storageRef, downloadError)
        return jsonResponse({ error: 'Unable to retrieve protected book from storage.' }, 500)
      }

      const rawBytes = new Uint8Array(await fileBlob.arrayBuffer())
      const shortOrder = orderId === 'ADMIN-PREVIEW'
        ? 'ADMIN'
        : (orderId || user.id).slice(0, 8).toUpperCase()
      const dateStamp = new Date().toISOString().slice(0, 10)

      const buyerEmail = (user.email || userProfile?.email || user.id.slice(0, 8)).trim()
      const buyerPhone = (
        userProfile?.phone_number ||
        user.phone ||
        orderShippingAddress?.phone ||
        ''
      ).trim()
      const fullNameFromProfile =
        userProfile?.first_name || userProfile?.last_name
          ? `${userProfile?.first_name || ''} ${userProfile?.last_name || ''}`.trim()
          : userProfile?.display_name
      const buyerName = (
        fullNameFromProfile ||
        orderShippingAddress?.name ||
        user.user_metadata?.display_name ||
        user.user_metadata?.full_name ||
        ''
      ).trim()

      const primaryLine = `Licensed to ${buyerEmail}${buyerPhone ? ` | ${buyerPhone}` : ''}`
      const secondaryLine = `${buyerName ? `${buyerName} | ` : ''}Order #${shortOrder} | ${dateStamp}`
      const fullWatermarkLabel = `${primaryLine} | ${secondaryLine}`

      const { bytes: outputBytes, watermarked } = await applyForensicWatermark(
        rawBytes,
        primaryLine,
        secondaryLine
      )

      return new Response(outputBytes, {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          'Pragma': 'no-cache',
          'Expires': '0',
          'X-Robots-Tag': 'noindex, nofollow, noarchive',
          'X-Document-Title': encodeURIComponent(product.title || 'ItaloStudy Book'),
          'X-Watermark-Label': encodeURIComponent(fullWatermarkLabel),
          'X-Order-Ref': shortOrder,
          'X-Pdf-Watermarked': watermarked ? 'true' : 'false',
        },
      })
    }

    // 7. Fallback for non-Supabase external URLs or legacy Cloudinary Public IDs
    if (product.download_url.startsWith('http://') || product.download_url.startsWith('https://')) {
      return jsonResponse({ url: product.download_url }, 200)
    }

    // @ts-ignore
    const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
    // @ts-ignore
    const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')
    const publicId = product.download_url.trim()

    if (!cloudName || !apiSecret) {
      const fallbackUrl = publicId.startsWith('http')
        ? publicId
        : `https://res.cloudinary.com/${cloudName || 'demo'}/image/upload/${publicId}`
      return jsonResponse({ url: fallbackUrl }, 200)
    }

    const toSign = `fl_attachment/${publicId}${apiSecret}`
    const hashBuffer = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(toSign))
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const base64 = btoa(String.fromCharCode.apply(null, hashArray as unknown as number[]))
    const signature = base64.replace(/\+/g, '-').replace(/\//g, '_').substring(0, 8)

    const isRaw = publicId.match(/\.(zip|rar|tar|gz|doc|docx|xls|xlsx|csv)$/i)
    const resourceType = isRaw ? 'raw' : 'image'
    const signedUrl = `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/s--${signature}--/fl_attachment/${publicId}`

    return jsonResponse({ url: signedUrl }, 200)
  } catch (error: any) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.error('Edge Function Error:', errorMessage)
    return jsonResponse({ error: errorMessage }, 400)
  }
})
