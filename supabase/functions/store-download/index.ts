// @ts-ignore
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
// @ts-ignore
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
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

    // 1. Get current user
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Unauthorized - Missing Authorization header')

    const token = authHeader.replace('Bearer ', '')
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser(token)
    
    if (userError || !user) {
      console.error('Auth Error:', userError?.message)
      throw new Error('Unauthorized')
    }

    // 2. Get product_id from body
    const { product_id } = await req.json()
    if (!product_id) throw new Error('Product ID required')

    // 3. Verify Purchase
    // Check if there's a 'paid' order containing this product_id directly
    const { data: directItem } = await supabaseClient
      .from('store_order_items')
      .select('id, store_orders!inner(id, status, user_id)')
      .eq('product_id', product_id)
      .eq('store_orders.user_id', user.id)
      .eq('store_orders.status', 'paid')
      .limit(1)
      .maybeSingle()

    let hasAccess = !!directItem;

    if (!hasAccess) {
      // Check if product is part of a purchased bundle
      // We look for any order item where the product is a bundle and contains this product_id
      const { data: bundleItem } = await supabaseClient
        .from('store_order_items')
        .select(`
          id, 
          store_orders!inner(status, user_id),
          store_products!inner(is_bundle, bundle_items)
        `)
        .eq('store_orders.user_id', user.id)
        .eq('store_orders.status', 'paid')
        .eq('store_products.is_bundle', true)
        .contains('store_products.bundle_items', [product_id])
        .limit(1)
        .maybeSingle()

      if (bundleItem) hasAccess = true;
    }

    if (!hasAccess) {
      throw new Error('No valid purchase found for this product.')
    }

    // 4. Get the secure resource path (public_id) from the product
    const { data: product, error: productError } = await supabaseClient
      .from('store_products')
      .select('download_url, title')
      .eq('id', product_id)
      .single()

    if (productError || !product?.download_url) {
      throw new Error('Product resource configuration missing.')
    }

    // If it's already a full URL (like Google Drive, Mega, AWS, etc), return it directly
    if (product.download_url.startsWith('http://') || product.download_url.startsWith('https://')) {
        return new Response(JSON.stringify({ url: product.download_url }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 200,
        })
    }

    // 5. Generate Signed Cloudinary Delivery URL
    // @ts-ignore
    const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
    // @ts-ignore
    const apiKey = Deno.env.get('CLOUDINARY_API_KEY')
    // @ts-ignore
    const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')

    const publicId = product.download_url.trim();

    if (!cloudName || !apiSecret) {
      // Fallback: If Cloudinary backend secrets are missing, assume it's a public asset 
      // or a direct link and return the standard delivery URL.
      const fallbackUrl = publicId.startsWith('http') 
        ? publicId 
        : `https://res.cloudinary.com/${cloudName || 'demo'}/image/upload/${publicId}`;
      
      return new Response(JSON.stringify({ url: fallbackUrl }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    // Generate a secure delivery URL signature (s--...--)
    // Cloudinary signatures do not include the resource/delivery type by default, 
    // only the transformations and the public ID.
    const toSign = `fl_attachment/${publicId}${apiSecret}`;
    const hashBuffer = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(toSign));
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    // Cloudinary uses base64url encoding for the signature
    const base64 = btoa(String.fromCharCode.apply(null, hashArray));
    const base64UrlSafe = base64.replace(/\+/g, '-').replace(/\//g, '_');
    const signature = base64UrlSafe.substring(0, 8);

    // Determine resource type: raw files usually have an extension like .zip, .rar
    const isRaw = publicId.match(/\.(zip|rar|tar|gz|doc|docx|xls|xlsx|csv)$/i);
    const resourceType = isRaw ? 'raw' : 'image';

    // Provide attachment flag (fl_attachment) to force download
    // Since assets are uploaded with the standard preset, the delivery type is 'upload' (not authenticated)
    const signedUrl = `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/s--${signature}--/fl_attachment/${publicId}`;

    return new Response(JSON.stringify({ url: signedUrl }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })

  } catch (error: any) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('Edge Function Error:', errorMessage);
    return new Response(JSON.stringify({ error: errorMessage }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    })
  }
})
