import crypto from 'node:crypto';
import type { DbExecutor } from './client';
import type {
  EditorialArticleCategory,
  EditorialArticleSection,
  SeoFaqItem,
} from '../../shared/types';

interface SeedEditorialArticle {
  slug: string;
  title: string;
  metaDescription: string;
  excerpt: string;
  category: EditorialArticleCategory;
  tags: string[];
  keywords: string[];
  sections: EditorialArticleSection[];
  faqs: SeoFaqItem[];
  relatedSlugs: string[];
  featuredImageUrl: string;
  featuredImageAlt: string;
  authorName: string;
  authorRole: string;
  readingTimeMinutes: number;
}

const SEED_ARTICLES: SeedEditorialArticle[] = [
  {
    slug: 'how-to-order-food-online-in-osogbo',
    title: 'How to Order Food Online in Osogbo Safely and Without Delay',
    metaDescription:
      'Step-by-step guide to ordering freshly cooked Jollof, swallow, suya, and drinks from verified Osogbo kitchens on Nítòsí across Oke-Fia, Olaiya, Dada Estate, and Lameco.',
    excerpt:
      'Learn how to browse verified Osogbo restaurants, specify gate landmarks for faster rider arrival, and pay via Paystack, Flutterwave, or USSD.',
    category: 'Food delivery',
    tags: ['Osogbo Food Delivery', 'Paystack', 'Live Tracking', 'Oke-Fia'],
    keywords: [
      'food delivery in Osogbo',
      'order food online Osogbo',
      'Osogbo restaurants delivery',
      'Nítòsí food ordering',
    ],
    featuredImageUrl: '/images/menu_jollof_goat.jpg',
    featuredImageAlt: 'Smoky firewood Jollof rice with peppered goat meat prepared by a verified Osogbo kitchen',
    authorName: 'Chef Biodun Adebisi',
    authorRole: 'Osogbo Culinary Partner Advisor',
    readingTimeMinutes: 4,
    relatedSlugs: [
      'where-to-order-local-swallow-and-jollof-in-osogbo',
      'how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo',
      'osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate',
    ],
    sections: [
      {
        heading: '1. Choose a verified Osogbo kitchen that is open now',
        paragraphs: [
          'Every restaurant on Nítòsí goes through physical premises checks and publishes verified opening hours in West Africa Time (WAT). Before building a basket, check the live Open Now indicator and average kitchen prep time listed on the restaurant page.',
          'Whether you are ordering lunch near Oke-Fia Roundabout or dinner toward Dada Estate and Ring Road / Lameco, filtering by neighbourhood helps you spot kitchens with shorter courier transit times.',
        ],
        bullets: [
          'Check live kitchen status and menu item availability before paying.',
          'Review estimated prep time (typically 15 to 30 minutes for fresh dishes).',
          'Add clear dietary or spice notes if a dish lists allergen information.',
        ],
      },
      {
        heading: '2. Add clear street landmarks for Osogbo riders',
        paragraphs: [
          'Street numbering varies across Osogbo neighbourhoods such as Alekuwodo, Oja Oba, and Osunjela. Including a nearby junction, bus stop, or gate colour cuts out extra back-and-forth phone calls when the dispatch rider nears your street.',
        ],
        bullets: [
          'Select your Osogbo delivery area accurately from the checkout dropdown.',
          'Include a helpful drop-off landmark such as “Call at the cream gate opposite the pharmacy”.',
          'Switch to Collection if you are already passing Station Road, Olaiya, or Oke-Fia.',
        ],
      },
      {
        heading: '3. Track your meal from kitchen acceptance to your gate',
        paragraphs: [
          'Once payment clears via Paystack or Flutterwave, the kitchen receives an instant order alert. You can watch every milestone—Accepted, Preparing, Ready for Dispatch, and Out for Delivery—right inside your Nítòsí customer account.',
        ],
      },
    ],
    faqs: [
      {
        question: 'Which areas in Osogbo are covered for food delivery on Nítòsí?',
        answer:
          'Active delivery coverage spans Oke-Fia, Olaiya, Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela.',
      },
      {
        question: 'Can I pick up my restaurant meal myself instead of using a rider?',
        answer:
          'Yes. Select Collection at checkout to pick up directly from the kitchen counter once the order status switches to Ready for Collection.',
      },
    ],
  },
  {
    slug: 'verified-pharmacies-in-osogbo-guide',
    title: 'How to Find Verified Pharmacies in Osogbo and Check Authentic Stock',
    metaDescription:
      'Discover how Nítòsí screens Osogbo pharmacies with PCN premises checks, superintendent pharmacist details, and verified opening hours for safer neighbourhood healthcare.',
    excerpt:
      'What goes into pharmacy verification in Osogbo—from PCN premises references and physical photographs to responsible over-the-counter availability checks.',
    category: 'Pharmacy and medicine delivery',
    tags: ['Verified Pharmacy', 'PCN Safety', 'Osogbo Healthcare', 'NAFDAC Checks'],
    keywords: [
      'verified pharmacies in Osogbo',
      'pharmacy delivery Osogbo',
      'PCN verified pharmacy Osogbo',
      'Oke-Fia pharmacy',
    ],
    featuredImageUrl: '/images/pharm_oluyole_store.jpg',
    featuredImageAlt: 'Interior dispensing counter of a verified neighbourhood pharmacy in Osogbo',
    authorName: 'Pharm. Folake Oyekanmi',
    authorRole: 'Superintendent Pharmacist Contributor',
    readingTimeMinutes: 5,
    relatedSlugs: [
      'pharmacy-stock-enquiry-and-prescription-check-osogbo',
      'osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate',
    ],
    sections: [
      {
        heading: 'Why verification matters for neighbourhood pharmacy access',
        paragraphs: [
          'Finding trusted healthcare essentials in Osogbo should not mean guessing whether a storefront is licensed or whether a cold-chain item is actually on the shelf. Nítòsí restricts public pharmacy discovery to dispensaries that submit premises photographs, a verifiable Pharmacy Council of Nigeria (PCN) license reference, and named superintendent pharmacist oversight.',
        ],
        bullets: [
          'PCN premises license reference checked before public verified status is granted.',
          'Real street address, landmark, and verified daily opening hours displayed transparently.',
          'Controlled narcotics and unapproved listings remain strictly excluded from online commerce.',
        ],
      },
      {
        heading: 'Over-the-counter essentials vs pharmacist-reviewed medicines',
        paragraphs: [
          'Everyday eligible items such as oral rehydration salts (ORS), zinc packs, or household paracetamol are clearly separated from medicines requiring pharmacist confirmation or a clinician prescription reference. This protects patients and aligns with Nigerian dispensary standards.',
        ],
      },
      {
        heading: 'Checking packaging and safety once your order arrives',
        paragraphs: [
          'Always verify that sealed foil packs, tamper-evident bags, batch numbers, and expiry dates are intact upon collection or delivery. Nítòsí does not provide medical diagnoses; consult your doctor or the dispensing pharmacist whenever you need dosing or symptom advice.',
        ],
      },
    ],
    faqs: [
      {
        question: 'Does Nítòsí sell controlled substances online?',
        answer:
          'No. Controlled substances are strictly blocked from online ordering and local delivery on Nítòsí in compliance with Nigerian regulations.',
      },
      {
        question: 'Can Nítòsí replace visiting a doctor or pharmacist?',
        answer:
          'No. Nítòsí connects you with verified Osogbo pharmacies to confirm stock and arrange eligible collection or delivery—clinical advice always comes from qualified professionals.',
      },
    ],
  },
  {
    slug: 'pharmacy-stock-enquiry-and-prescription-check-osogbo',
    title: 'How Pharmacy Availability Enquiries Work Before You Leave Home in Osogbo',
    metaDescription:
      'Avoid driving across Osogbo looking for specific medicines. Learn how Nítòsí availability enquiries confirm shelf stock and collection readiness first.',
    excerpt:
      'Use Nítòsí availability enquiries to verify exact formulations, cold-chain pens, or prescription items with verified Osogbo dispensaries before visiting.',
    category: 'Pharmacy and medicine delivery',
    tags: ['Stock Check', 'Prescriptions', 'Cold Chain', 'Olaiya'],
    keywords: [
      'check medicine availability Osogbo',
      'pharmacy stock enquiry Osogbo',
      'prescription pharmacy Osogbo',
      'Olaiya pharmacy Osogbo',
    ],
    featuredImageUrl: '/images/prod_insulin_pen.jpg',
    featuredImageAlt: 'Temperature-monitored insulin pen handled through a verified Osogbo pharmacy stock check',
    authorName: 'Pharm. Folake Oyekanmi',
    authorRole: 'Superintendent Pharmacist Contributor',
    readingTimeMinutes: 4,
    relatedSlugs: [
      'verified-pharmacies-in-osogbo-guide',
      'how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo',
    ],
    sections: [
      {
        heading: 'Stop guessing whether a formulation is in stock',
        paragraphs: [
          'When a clinic prescription specifies a particular strength, inhaler, or cold-chain pen, calling multiple numbers across Oke-Fia and Olaiya wastes valuable time. On Nítòsí, you can send a structured availability enquiry referencing the medicine name, strength, and preferred fulfilment method (Collection or Delivery).',
        ],
      },
      {
        heading: 'What happens after you send an enquiry (ENQ)',
        paragraphs: [
          'Your enquiry routes directly to the selected verified pharmacy’s merchant workspace with an automatic 120-minute response window. A dispensary staff member reviews shelf stock and replies with confirmed availability, indicative Naira pricing, and counter readiness timing.',
        ],
        bullets: [
          'Receive an email or in-app notification as soon as the pharmacy replies.',
          'Present your physical or verifiable clinician prescription reference at counter pickup or checkout verification.',
          'If one branch is out of stock, submit an enquiry with another verified Osogbo pharmacy in seconds.',
        ],
      },
    ],
    faqs: [
      {
        question: 'How long do Osogbo pharmacies have to reply to a stock check?',
        answer:
          'Availability enquiries remain active for 120 minutes by default so you always receive timely, actionable shelf confirmation.',
      },
    ],
  },
  {
    slug: 'where-to-order-local-swallow-and-jollof-in-osogbo',
    title: 'Ordering Authentic Firewood Jollof, Pounded Yam & Suya in Osogbo',
    metaDescription:
      'Explore freshly prepared firewood Jollof, pounded yam with egusi, Ofada rice, and charred beef suya from verified kitchens across Osogbo.',
    excerpt:
      'From heritage swallow kitchens near Oke-Fia to evening suya grills along Lameco Roundabout, see what is freshly prepared across Osogbo on Nítòsí.',
    category: 'Local restaurants',
    tags: ['Jollof Osogbo', 'Pounded Yam', 'Suya Lameco', 'Ofada Rice'],
    keywords: [
      'best restaurants in Osogbo',
      'pounded yam delivery Osogbo',
      'suya Ring Road Lameco Osogbo',
      'Jollof rice Osogbo',
    ],
    featuredImageUrl: '/images/rest_oriolokun_dining.jpg',
    featuredImageAlt: 'Freshly prepared Nigerian rice and local swallow meal ready for dispatch in Osogbo',
    authorName: 'Chef Biodun Adebisi',
    authorRole: 'Osogbo Culinary Partner Advisor',
    readingTimeMinutes: 4,
    relatedSlugs: [
      'how-to-order-food-online-in-osogbo',
      'osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate',
    ],
    sections: [
      {
        heading: 'Heritage swallows and smoky pot cooking in central Osogbo',
        paragraphs: [
          'Osogbo’s food culture blends rich Yoruba home kitchens with fast evening grill spots. Verified kitchens list real dish descriptions, Naira prices, dietary notes, and kitchen prep windows so families and workers know exactly what arrives.',
        ],
        bullets: [
          'Firewood Jollof rice with slow-braised peppered goat and sweet plantain.',
          'Hand-pounded yam paired with egusi Ijebu and fresh ugu greens.',
          'Unpolished Ofada rice served with smoky green pepper ayamase sauce.',
          'Charred beef suya with toasted yaji spice and chilled tigernut or spiced zobo drinks.',
        ],
      },
      {
        heading: 'Timing family orders and group lunches',
        paragraphs: [
          'Freshly pounded swallow and firewood dishes typically require 20 to 30 minutes of active kitchen preparation. Placing lunch orders 35 minutes ahead of your break ensures food moves straight from the pot into insulated courier dispatch bags.',
        ],
      },
    ],
    faqs: [
      {
        question: 'Are restaurant menu prices on Nítòsí identical to Naira shelf pricing?',
        answer:
          'Menus show itemized Naira pricing alongside clear delivery and capped platform service fees before you authorize payment.',
      },
    ],
  },
  {
    slug: 'how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo',
    title: 'How Live Rider Dispatch & Real-Time Tracking Works Across Osogbo',
    metaDescription:
      'See how Nítòsí matches verified Osogbo orders to nearby dispatch riders, calculates delivery ETAs, and updates your live map until drop-off.',
    excerpt:
      'Inside Nítòsí’s wave-based Osogbo rider dispatch system—from merchant readiness to real-time arrival updates.',
    category: 'Customer guides',
    tags: ['Rider Dispatch', 'Live Map', 'Delivery ETA', 'Osogbo Riders'],
    keywords: [
      'live rider tracking Osogbo',
      'delivery service in Osogbo',
      'same day delivery Osogbo',
      'Nitosi dispatch',
    ],
    featuredImageUrl: '/images/rest_asawa_grill.jpg',
    featuredImageAlt: 'Nítòsí dispatch courier prepared for local neighbourhood delivery in Osogbo',
    authorName: 'Nítòsí Operations Team',
    authorRole: 'Oke-Fia Dispatch Operations',
    readingTimeMinutes: 4,
    relatedSlugs: [
      'how-to-order-food-online-in-osogbo',
      'osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate',
    ],
    sections: [
      {
        heading: 'Merchant confirmation comes before courier pickup',
        paragraphs: [
          'To keep riders from waiting idle at busy kitchens or pharmacy counters, Nítòsí coordinates dispatch once an order is accepted and nearing readiness. Nearby verified Osogbo riders receive distance-aware dispatch offers so pickup happens smoothly.',
        ],
      },
      {
        heading: 'Live tracking inside your customer account',
        paragraphs: [
          'Once a rider accepts your delivery, your Account page displays live route geometry, rider vehicle details, estimated arrival minutes, and approaching alerts as the rider nears your street.',
        ],
        bullets: [
          'Keep your registered phone number active in case the rider needs gate confirmation.',
          'Review your order number (ORD-OSG-...) upon delivery handoff.',
          'Contact customer support directly from your account if a rider reports an access delay.',
        ],
      },
    ],
    faqs: [
      {
        question: 'What if no rider is nearby when I place a late order?',
        answer:
          'Dispatch automatically expands search radius waves across Osogbo and flags operations support if escalation is needed, or you can switch eligible orders to direct counter collection.',
      },
    ],
  },
  {
    slug: 'ussd-ordering-and-payment-safety-on-nitosi-osogbo',
    title: 'USSD Ordering & Payment Protection on Nítòsí in Osogbo',
    metaDescription:
      'Order essentials in Osogbo even on low-data connections via USSD, and learn how Nítòsí verifies Paystack and Flutterwave payments securely.',
    excerpt:
      'Discover how Nítòsí combines web checkout, USSD ordering convenience, and webhook-verified Naira payments for Osogbo customers.',
    category: 'Customer guides',
    tags: ['USSD Ordering', 'Paystack', 'Flutterwave', 'Payment Security'],
    keywords: [
      'USSD food ordering Osogbo',
      'Paystack delivery Osogbo',
      'Flutterwave Osogbo ordering',
      'Nitosi support',
    ],
    featuredImageUrl: '/images/local_odua_botanical.jpg',
    featuredImageAlt: 'Local Osogbo merchant packaging orders neatly for neighbourhood delivery or collection',
    authorName: 'Nítòsí Operations Team',
    authorRole: 'Trust & Payments Engineering',
    readingTimeMinutes: 4,
    relatedSlugs: [
      'how-to-order-food-online-in-osogbo',
      'how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo',
    ],
    sections: [
      {
        heading: 'Resilient ordering for smartphones and USSD',
        paragraphs: [
          'Unstable mobile data should not stop households in Osogbo from ordering essentials. Alongside full web and installable PWA discovery, Nítòsí supports structured USSD callbacks for eligible merchant orders.',
        ],
      },
      {
        heading: 'Webhook-verified payments and refund accountability',
        paragraphs: [
          'All online web payments run through Paystack or Flutterwave using server-verified webhooks before an order progresses to fulfilment. Your order history permanently stores payment reference IDs and itemized Naira receipts.',
        ],
      },
    ],
    faqs: [
      {
        question: 'Which payment gateways does Nítòsí accept?',
        answer:
          'Customers can pay in Nigerian Naira (NGN) via Flutterwave or Paystack, with server-verified confirmation before kitchen or pharmacy fulfilment begins.',
      },
    ],
  },
  {
    slug: 'osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate',
    title: 'Osogbo Neighbourhood Guide: Oke-Fia, Olaiya, Dada Estate, Alekuwodo & Lameco',
    metaDescription:
      'Explore Nítòsí’s active delivery zones in Osogbo—from Oke-Fia and Olaiya Flyover to Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela.',
    excerpt:
      'A practical local guide to how Nítòsí serves each Osogbo corridor, typical courier handoff speeds, and verified merchants nearby.',
    category: 'Local guides',
    tags: ['Oke-Fia', 'Olaiya', 'Dada Estate', 'Ring Road Lameco', 'Osunjela'],
    keywords: [
      'Osogbo delivery zones',
      'Oke-Fia Osogbo delivery',
      'Dada Estate Osogbo food delivery',
      'Ring Road Lameco restaurants',
    ],
    featuredImageUrl: '/images/hero_osogbo_market.jpg',
    featuredImageAlt: 'Vibrant local commerce and fresh market produce in Osogbo, Osun State',
    authorName: 'Nítòsí Local Directory Team',
    authorRole: 'Osogbo Market Operations',
    readingTimeMinutes: 5,
    relatedSlugs: [
      'how-to-order-food-online-in-osogbo',
      'verified-pharmacies-in-osogbo-guide',
      'how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo',
    ],
    sections: [
      {
        heading: 'Central Osogbo Hubs: Oke-Fia, Olaiya & Oja Oba',
        paragraphs: [
          'Oke-Fia, Olaiya, and Oja Oba anchor Osogbo’s daytime offices, hospitals, and commercial streets. Because several verified pharmacies and heritage kitchens sit within this central ring, collection and same-corridor delivery turnaround times are among the fastest in town.',
        ],
      },
      {
        heading: 'Residential & Ring Corridors: Alekuwodo, Dada Estate, Lameco & Osunjela',
        paragraphs: [
          'Evening food and family healthcare deliveries flow heavily toward Alekuwodo, Dada Estate, Ring Road / Lameco, and the Osunjela axis. Selecting the right neighbourhood filter in Nítòsí automatically narrows results to nearby open merchants and sets accurate dispatch expectations.',
        ],
        bullets: [
          'Oke-Fia & Gbongan Road: Healthcare dispensaries and heritage dining.',
          'Olaiya & Station Road: Community pharmacies and quick counter pickups.',
          'Oja Oba & Palace Road: Local wellness retail and central trade.',
          'Ring Road / Lameco & Dada Estate: Evening suya, Ofada bowls, and household delivery.',
          'Alekuwodo & Osunjela: Direct doorstep dispatch with clear landmark notes.',
        ],
      },
    ],
    faqs: [
      {
        question: 'Does Nítòsí operate outside Osogbo right now?',
        answer:
          'Nítòsí currently operates actively across Osogbo, Osun State so merchant verification, stock reliability, and local courier quality remain consistently high.',
      },
    ],
  },
];

export async function ensureEditorialArticlesSeeded(db: DbExecutor): Promise<void> {
  const existing = await db.queryOne<{ count: number | string }>(
    'SELECT COUNT(*)::int AS count FROM editorial_articles',
  );
  if (Number(existing?.count ?? 0) > 0) {
    // Repair any legacy local seeded image references cleanly
    await db.execute(
      `UPDATE editorial_articles
       SET featured_image_url = CASE featured_image_url
         WHEN '/images/pharm_oluyole_care.jpg' THEN '/images/pharm_oluyole_store.jpg'
         WHEN '/images/rest_iye_amala.jpg' THEN '/images/rest_oriolokun_dining.jpg'
         WHEN '/images/rider_osogbo_dispatch.jpg' THEN '/images/rest_asawa_grill.jpg'
         ELSE featured_image_url
       END
       WHERE featured_image_url IN (
         '/images/pharm_oluyole_care.jpg',
         '/images/rest_iye_amala.jpg',
         '/images/rider_osogbo_dispatch.jpg'
       )`,
    );
    return;
  }

  const now = new Date().toISOString();
  for (let i = 0; i < SEED_ARTICLES.length; i++) {
    const art = SEED_ARTICLES[i];
    // Stagger published_at slightly so natural ordering matches curated list cleanly
    const publishedAt = new Date(Date.now() - i * 86_400_000).toISOString();
    await db.execute(
      `INSERT INTO editorial_articles (
        id, slug, title, meta_description, excerpt, category,
        tags_json, keywords_json, sections_json, faq_json, related_slugs_json,
        featured_image_url, featured_image_alt, author_name, author_role,
        reading_time_minutes, status, published_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb,
        $12, $13, $14, $15,
        $16, 'PUBLISHED', $17, $18, $19
      )
      ON CONFLICT (slug) DO NOTHING`,
      [
        crypto.randomUUID(),
        art.slug,
        art.title,
        art.metaDescription,
        art.excerpt,
        art.category,
        JSON.stringify(art.tags),
        JSON.stringify(art.keywords),
        JSON.stringify(art.sections),
        JSON.stringify(art.faqs),
        JSON.stringify(art.relatedSlugs),
        art.featuredImageUrl,
        art.featuredImageAlt,
        art.authorName,
        art.authorRole,
        art.readingTimeMinutes,
        publishedAt,
        now,
        now,
      ],
    );
  }
}
