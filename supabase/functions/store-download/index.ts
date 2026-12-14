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

async function sha1Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function runBackground(task: Promise<unknown>) {
  try {
    // @ts-ignore
    const er = globalThis?.EdgeRuntime
    if (er && typeof er.waitUntil === 'function') {
      er.waitUntil(task)
      return
    }
  } catch {
    // ignore
  }
  void task.catch(() => {})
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
    const pdfDoc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    })
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const pages = pdfDoc.getPages()
    const baseWidth = Math.max(1, font.widthOfTextAtSize(safeLine1, 12))
    const footerPrefix = `${safeLine1}${safeLine2 ? ` | ${safeLine2}` : ''} | Page `
    const metricsCache = new Map<string, { diagSize: number; footerSize: number; xDiag: number; yDiag: number }>()

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]
      const { width, height } = page.getSize()
      const dimKey = `${Math.round(width)}x${Math.round(height)}`
      let m = metricsCache.get(dimKey)
      if (!m) {
        const maxDiagWidth = Math.hypot(width, height) * 0.56
        const diagSize = Math.max(8, Math.min(12.5, 12 * (maxDiagWidth / baseWidth)))
        const sampleFooter = `${footerPrefix}${pages.length}`
        const maxFooterW = width - 48
        const rawFooterW = Math.max(1, font.widthOfTextAtSize(sampleFooter, 7.5))
        const footerSize = Math.max(5.5, Math.min(7.5, 7.5 * (maxFooterW / rawFooterW)))
        m = {
          diagSize,
          footerSize,
          xDiag: Math.max(28, width * 0.14),
          yDiag: height * 0.28,
        }
        metricsCache.set(dimKey, m)
      }

      page.drawText(safeLine1, {
        x: m.xDiag,
        y: m.yDiag,
        size: m.diagSize,
        font,
        color: rgb(0.28, 0.32, 0.42),
        opacity: 0.16,
        rotate: degrees(34),
      })

      if (safeLine2) {
        page.drawText(safeLine2, {
          x: m.xDiag + 14,
          y: m.yDiag - 20,
          size: Math.max(7.5, m.diagSize - 1.5),
          font,
          color: rgb(0.28, 0.32, 0.42),
          opacity: 0.14,
          rotate: degrees(34),
        })
      }

      page.drawText(`${footerPrefix}${i + 1}`, {
        x: 24,
        y: 12,
        size: m.footerSize,
        font,
        color: rgb(0.35, 0.38, 0.45),
        opacity: 0.42,
      })
    }

    // useObjectStreams: false skips expensive JS deflate object-stream packing (4x-8x faster in Edge isolates)
    return {
      bytes: await pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false }),
      watermarked: true,
    }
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

    // 3-5. Run verification, profile, product, and access log queries in parallel
    let directQuery = supabaseClient
      .from('store_order_items')
      .select('id, store_orders!inner(id, status, user_id, shipping_address, created_at)')
      .eq('product_id', product_id)
      .eq('store_orders.user_id', user.id)
      .in('store_orders.status', ['paid', 'delivered'])

    if (requestedOrderId) {
      directQuery = directQuery.eq('store_orders.id', requestedOrderId)
    }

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

    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('cf-connecting-ip') ||
      'unknown'
    const userAgent = req.headers.get('user-agent') || ''
    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

    const [
      { data: directItems },
      { data: bundleItems },
      { data: userProfile },
      { data: product, error: productError },
      { data: recentLogs },
      { data: pricingSetting },
    ] = await Promise.all([
      directQuery,
      bundleQuery,
      supabaseClient
        .from('profiles')
        .select('email, first_name, last_name, display_name, phone_number, role, selected_plan, subscription_expiry_date')
        .eq('id', user.id)
        .maybeSingle(),
      supabaseClient
        .from('store_products')
        .select('download_url, title, updated_at')
        .eq('id', product_id)
        .single(),
      supabaseClient
        .from('store_access_logs')
        .select('ip_address')
        .eq('user_id', user.id)
        .eq('product_id', product_id)
        .gte('created_at', sinceIso),
      supabaseClient
        .from('system_settings')
        .select('value')
        .eq('key', 'pricing_plans')
        .maybeSingle(),
    ])

    let orderId = ''
    let orderShippingAddress: any = null
    let hasAccess = false

    const sortedDirect = (directItems || []).sort((a: any, b: any) =>
      new Date(b.store_orders?.created_at || 0).getTime() - new Date(a.store_orders?.created_at || 0).getTime()
    )

    if (sortedDirect.length > 0) {
      hasAccess = true
      orderId = (sortedDirect[0] as any).store_orders?.id || ''
      orderShippingAddress = (sortedDirect[0] as any).store_orders?.shipping_address || null
    }

    if (!hasAccess) {
      const sortedBundle = (bundleItems || []).sort((a: any, b: any) =>
        new Date(b.store_orders?.created_at || 0).getTime() - new Date(a.store_orders?.created_at || 0).getTime()
      )

      if (sortedBundle.length > 0) {
        hasAccess = true
        orderId = (sortedBundle[0] as any).store_orders?.id || ''
        orderShippingAddress = (sortedBundle[0] as any).store_orders?.shipping_address || null
      }
    }

    if (!hasAccess && userProfile?.selected_plan && !['', 'explorer', 'free'].includes(String(userProfile.selected_plan))) {
      const expiryOk = !userProfile.subscription_expiry_date || new Date(userProfile.subscription_expiry_date).getTime() > Date.now()
      const plansArr = (pricingSetting?.value as any)?.plans
      if (expiryOk && Array.isArray(plansArr)) {
        const matchedPlan = plansArr.find((p: any) => p.id === userProfile.selected_plan)
        const includedIds: string[] = Array.isArray(matchedPlan?.includedProductIds) ? matchedPlan.includedProductIds : []
        if (includedIds.includes(product_id)) {
          hasAccess = true
          orderId = `PLAN-${String(userProfile.selected_plan).toUpperCase()}`
        } else if (includedIds.length > 0) {
          const { data: includedBundles } = await supabaseClient
            .from('store_products')
            .select('id')
            .in('id', includedIds)
            .eq('is_bundle', true)
            .contains('bundle_items', [product_id])
            .limit(1)
          if (includedBundles && includedBundles.length > 0) {
            hasAccess = true
            orderId = `PLAN-${String(userProfile.selected_plan).toUpperCase()}`
          }
        }
      }
    }

    if (!hasAccess && userProfile && ['admin', 'sub_admin'].includes(userProfile.role)) {
      hasAccess = true
      orderId = 'ADMIN-PREVIEW'
    }

    if (!hasAccess) {
      return jsonResponse({ error: 'No valid purchase found for this product.' }, 403)
    }

    if (productError || !product?.download_url) {
      return jsonResponse({ error: 'Product resource configuration missing.' }, 404)
    }

    if (recentLogs && clientIp !== 'unknown') {
      const distinctIps = new Set(recentLogs.map((r: any) => r.ip_address).filter(Boolean))
      if (!distinctIps.has(clientIp) && distinctIps.size >= 8 && orderId !== 'ADMIN-PREVIEW') {
        return jsonResponse({ error: 'Suspicious sharing activity detected on this book (too many locations).' }, 403)
      }
    }

    // Fire-and-forget audit log write so it adds 0ms latency
    runBackground(
      supabaseClient.from('store_access_logs').insert({
        user_id: user.id,
        product_id,
        order_id: orderId || null,
        ip_address: clientIp,
        user_agent: userAgent.slice(0, 300),
      })
    )

    // 6. Stream PDF directly from private Supabase Storage with verified user watermark + per-buyer cache
    const storageRef = parseSupabaseStorageRef(product.download_url)
    if (storageRef) {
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

      const cacheSig = await sha1Hex(
        `${user.id}|${product_id}|${shortOrder}|${product.download_url}|${product.updated_at || ''}|${buyerEmail}|${buyerPhone}`
      )
      const cachePath = `__wm_cache/${user.id}/${cacheSig}.pdf`

      let outputBytes: Uint8Array | null = null
      let watermarked = true

      // Try pre-watermarked cache first (skips pdf-lib completely on repeat opens)
      const { data: cachedBlob } = await supabaseClient.storage
        .from(storageRef.bucket)
        .download(cachePath)

      if (cachedBlob) {
        outputBytes = new Uint8Array(await cachedBlob.arrayBuffer())
      } else {
        const { data: fileBlob, error: downloadError } = await supabaseClient.storage
          .from(storageRef.bucket)
          .download(storageRef.objectPath)

        if (downloadError || !fileBlob) {
          console.error('Supabase Storage download failed:', storageRef, downloadError)
          return jsonResponse({ error: 'Unable to retrieve protected book from storage.' }, 500)
        }

        const rawBytes = new Uint8Array(await fileBlob.arrayBuffer())
        const res = await applyForensicWatermark(rawBytes, primaryLine, secondaryLine)
        outputBytes = res.bytes
        watermarked = res.watermarked

        if (watermarked && outputBytes.byteLength <= 45 * 1024 * 1024) {
          runBackground(
            supabaseClient.storage
              .from(storageRef.bucket)
              .upload(cachePath, outputBytes, {
                contentType: 'application/pdf',
                upsert: true,
              })
          )
        }
      }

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
