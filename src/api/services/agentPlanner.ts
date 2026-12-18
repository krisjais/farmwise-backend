import {
  sanitizeAgentActions,
  type ActionValidationContext,
  type AgentAction,
  type AgentInteractionMode,
} from "../../domain/index.js";
import type { FieldDashboardSnapshot } from "./dashboard.js";

type Lang = "en-IN" | "hi-IN" | "mr-IN" | "hinglish";

function toSpeechLocale(lang: Lang, fallback?: "en-IN" | "hi-IN" | "mr-IN"): "en-IN" | "hi-IN" | "mr-IN" {
  if (lang === "hi-IN" || lang === "hinglish") return "hi-IN";
  if (lang === "mr-IN") return "mr-IN";
  return fallback ?? "en-IN";
}

function localizedInstruction(lang: Lang, en: string, hi: string, mr: string, hinglish: string): string {
  if (lang === "hi-IN") return hi;
  if (lang === "mr-IN") return mr;
  if (lang === "hinglish") return hinglish;
  return en;
}

export function planAgentActions(params: {
  message: string;
  lang: Lang;
  preferredLocale?: "en-IN" | "hi-IN" | "mr-IN";
  interactionMode: AgentInteractionMode;
  snapshot: FieldDashboardSnapshot;
  reportId?: string | null;
  answerText: string;
  trackingBooking?: { bookingId: string; leg: "delivery" | "collection" } | null;
  validationContext: ActionValidationContext;
}): { actions: AgentAction[]; rejectedCount: number; handledCommand: boolean } {
  const {
    message,
    lang,
    preferredLocale,
    interactionMode,
    snapshot,
    reportId,
    answerText,
    trackingBooking,
    validationContext,
  } = params;

  if (interactionMode !== "agent") {
    return { actions: [], rejectedCount: 0, handledCommand: false };
  }

  const lower = message.toLowerCase();
  const raw: AgentAction[] = [];
  const fieldId = snapshot.field.id;
  let handledCommand = false;

  // 1. Mutating actions ALWAYS require explicit confirmation (Safety Rule 8)
  if (/(book\s*(tractor|pump|pipe|equipment)|create\s*booking|confirm\s*booking|किराये पर बुक|बुक कर)/i.test(lower)) {
    handledCommand = true;
    raw.push({
      type: "NAVIGATE",
      screenId: "rentals",
      fieldId,
      reason: "Open verified listings to inspect price before confirming booking",
    });
    raw.push({
      type: "REQUEST_CONFIRMATION",
      operation: "create_booking",
      targetScreenId: "rentals",
      summary: localizedInstruction(
        lang,
        "Please review dates, transport breakdown, and confirm before creating a rental booking.",
        "बुकिंग करने से पहले तारीख और पूरा किराया जांचकर पुष्टि करें।",
        "बुकिंग करण्यापूर्वी तारखा आणि संपूर्ण दर तपासून पुष्टी करा.",
        "Booking karne se pehle dates aur poora kiraya check karke confirm karein."
      ),
      requiresExplicitConfirm: true,
    });
  } else if (/(cancel\s*booking|booking\s*cancel|बुकिंग\s*रद्द|रद्द\s*करा)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "bookings", fieldId });
    raw.push({
      type: "REQUEST_CONFIRMATION",
      operation: "cancel_booking",
      targetScreenId: "bookings",
      summary: localizedInstruction(
        lang,
        "Cancelling a booking releases reserved dates. Confirm on the Bookings page.",
        "बुकिंग रद्द करने से आरक्षित तारीखें हट जाएंगी। बुकिंग पेज पर पुष्टि करें।",
        "बुकिंग रद्द केल्यास आरक्षित तारखा सुटतील. बुकिंग पृष्ठावर पुष्टी करा.",
        "Booking cancel karne se reserved dates hat jayengi. Bookings page par confirm karein."
      ),
      requiresExplicitConfirm: true,
    });
  } else if (/(delete\s*(report|field|farm|record)|हटा|मिटा|डिलीट)/i.test(lower)) {
    handledCommand = true;
    raw.push({
      type: "REQUEST_CONFIRMATION",
      operation: "delete_record",
      targetScreenId: "farm",
      summary: localizedInstruction(
        lang,
        "Deleting farm or report records requires your explicit confirmation.",
        "खेत या रिपोर्ट रिकॉर्ड हटाने के लिए आपकी स्पष्ट पुष्टि आवश्यक है।",
        "शेत किंवा अहवाल नोंदी हटवण्यासाठी तुमची स्पष्ट पुष्टी आवश्यक आहे.",
        "Farm ya report record delete karne ke liye aapki confirm permission zaroori hai."
      ),
      requiresExplicitConfirm: true,
    });
  } else if (/(start\s*(live\s*)?gps|share\s*location|लोकेशन\s*शेअर)/i.test(lower)) {
    handledCommand = true;
    raw.push({
      type: "REQUEST_CONFIRMATION",
      operation: "start_tracking_share",
      targetScreenId: "tracking",
      summary: localizedInstruction(
        lang,
        "Sharing live delivery GPS requires explicit consent on the Tracking screen.",
        "लाइव डिलीवरी GPS साझा करने के लिए ट्रैकिंग स्क्रीन पर स्पष्ट सहमति ज़रूरी है।",
        "थेट पोहोच GPS शेअर करण्यासाठी ट्रॅकिंग स्क्रीनवर स्पष्ट संमती आवश्यक आहे.",
        "Live delivery GPS share karne ke liye Tracking screen par explicit consent zaroori hai."
      ),
      requiresExplicitConfirm: true,
    });
  } else if (/(pay\s*owner|payment|भुगतान|पेमेंट)/i.test(lower) && /(mark|send|confirm|कर|भेज)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "bookings", fieldId });
    raw.push({
      type: "REQUEST_CONFIRMATION",
      operation: "mark_payment",
      targetScreenId: "bookings",
      summary: localizedInstruction(
        lang,
        "Review payment details on Bookings and confirm directly.",
        "बुकिंग पेज पर भुगतान विवरण जांचकर पुष्टि करें।",
        "बुकिंग पृष्ठावर पेमेंट तपशील तपासून पुष्टी करा.",
        "Bookings page par payment details check karke confirm karein."
      ),
      requiresExplicitConfirm: true,
    });
  }

  // 2. Language switching commands
  if (!handledCommand && /(hindi\s*(mein|me|kar|language|bhasha)|हिंदी\s*(में|करो|भाषा)|switch\s*to\s*hindi|speak\s*hindi)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "CHANGE_LANGUAGE", locale: "hi-IN" });
  } else if (!handledCommand && /(marathi\s*(madhe|mein|me|kar|language|bhasha)|मराठी(त|मध्ये|\s*करा|\s*भाषा)|switch\s*to\s*marathi|speak\s*marathi)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "CHANGE_LANGUAGE", locale: "mr-IN" });
  } else if (!handledCommand && /(english\s*(mein|me|kar|language)|switch\s*to\s*english|angrezi)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "CHANGE_LANGUAGE", locale: "en-IN" });
  }

  // 3. Soil Testing Centre Discovery ("Mujhe mitti test karwani hai", "Where can I test soil?")
  if (!handledCommand && /(mitti\s*(test|janch|check|karwani|karana|lab)|soil\s*(test|testing|lab|cent[er]{2})|माती\s*(तपासणी|केंद्र)|मिट्टी\s*(जांच|परीक्षण|प्रयोगशाला)|kahan\s*test)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "soil_centres", fieldId });
    raw.push({ type: "SCROLL_TO_SECTION", screenId: "soil_centres", sectionId: "soil_centres" });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "soil_centres",
      targetId: "soil_centres_list",
      instruction: localizedInstruction(
        lang,
        "Check nearest Government Soil Testing Labs & KVKs, or tap Directions.",
        "नज़दीकी सरकारी मिट्टी प्रयोगशाला और KVK देखें या दिशा-निर्देश खोलें।",
        "जवळची सरकारी माती तपासणी केंद्रे व KVK पहा किंवा मार्ग उघडा.",
        "Apne khet ke paas ke sarkari Soil Testing Labs aur KVK yahan dekhein."
      ),
      arrowDirection: "down",
    });
  }

  // 4. Soil Report Scan / Upload / Open
  if (!handledCommand && /(scan\s*(soil|report|card)|upload\s*(soil|report|card)|soil\s*health\s*card|report\s*(khol|open|dekh|samjh)|रिपोर्ट\s*(अपलोड|स्कैन|खोल))/i.test(lower)) {
    handledCommand = true;
    const authorizedReports = validationContext.authorizedReportIds;
    const reportIsAuthorized = authorizedReports && ("has" in authorizedReports
      ? authorizedReports.has(reportId ?? "")
      : authorizedReports.includes(reportId ?? ""));
    if (reportId && /(open|khol|dekh|samjh)/i.test(lower) && reportIsAuthorized) {
      raw.push({ type: "OPEN_REPORT", reportId, fieldId });
    } else {
      raw.push({ type: "NAVIGATE", screenId: "soil_report", fieldId });
      raw.push({
        type: "HIGHLIGHT_COMPONENT",
        screenId: "soil_report",
        targetId: "soil_upload_btn",
        instruction: localizedInstruction(
          lang,
          "Upload your Soil Health Card photo or PDF here to analyze it.",
          "विश्लेषण के लिए यहाँ अपना सॉइल हेल्थ कार्ड फोटो या PDF अपलोड करें।",
          "विश्लेषणासाठी येथे तुमचे सॉईल हेल्थ कार्ड फोटो किंवा PDF अपलोड करा.",
          "Yahan apna Soil Health Card photo ya PDF upload karein."
        ),
        arrowDirection: "down",
      });
    }
  }

  // 5. Farm Switcher / Farm Location Pin
  if (!handledCommand && /(switch\s*farm|change\s*farm|other\s*farm|khet\s*badl|dusra\s*khet|खेत\s*बदल|शेत\s*बदल)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "OPEN_FARM_SELECTOR" });
  } else if (!handledCommand && /(set\s*(farm\s*)?location|farm\s*pin|location\s*set|khet\s*ka\s*location|पिन\s*सेट|स्थान\s*निवडा)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "farm", fieldId });
    raw.push({ type: "OPEN_MODAL", screenId: "farm", modalId: "farm_location" });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "farm",
      targetId: "farm_location_btn",
      instruction: localizedInstruction(
        lang,
        "Confirm your farm GPS pin or pick your village here.",
        "यहाँ अपने खेत का GPS पिन या गाँव चुनें।",
        "येथे तुमच्या शेताचा GPS पिन किंवा गाव निवडा.",
        "Yahan apne khet ka GPS pin ya gaon confirm karein."
      ),
      arrowDirection: "up",
    });
  }

  // 6. Equipment Tracking ("Mera tractor kitni door hai?", "Track delivery")
  if (!handledCommand && trackingBooking) {
    handledCommand = true;
    raw.push({ type: "OPEN_TRACKING", bookingId: trackingBooking.bookingId, leg: trackingBooking.leg });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "tracking",
      targetId: "tracking_map",
      instruction: localizedInstruction(
        lang,
        "Live delivery progress and remaining distance are shown on this map.",
        "इस नक्शे पर लाइव डिलीवरी स्थिति और बाकी दूरी देखें।",
        "या नकाशावर थेट पोहोच स्थिती आणि उरलेले अंतर पहा.",
        "Is map par live delivery status aur baaki doori dekhein."
      ),
      arrowDirection: "down",
    });
  } else if (!handledCommand && /(my\s*bookings?|track|kitni\s*door|dispatch|बुकिंग|ट्रैक)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "bookings", fieldId });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "bookings",
      targetId: "bookings_list",
      instruction: localizedInstruction(
        lang,
        "Select any confirmed booking to track delivery live.",
        "लाइव डिलीवरी देखने के लिए किसी पक्की बुकिंग को चुनें।",
        "थेट पोहोच पाहण्यासाठी निश्चित केलेली बुकिंग निवडा.",
        "Live tracking dekhne ke liye confirmed booking chunein."
      ),
      arrowDirection: "down",
    });
  }

  // 7. Hyperlocal Rentals Discovery & Filter ("Mere khet ke 10 km andar tractor dikhao", "5 km pump")
  if (!handledCommand && /(tractor|pump|pipe|generator|equipment|rental|kiraya|ट्रैक्टर|पंप|पाइप|अवजार|उपकरण)/i.test(lower)) {
    handledCommand = true;
    const category = /tractor|ट्रैक्टर|ट्रॅक्टर/i.test(lower)
      ? "tractor"
      : /pump|पंप/i.test(lower)
        ? "pump"
        : /pipe|पाइप|पाईप/i.test(lower)
          ? "pipes"
          : /generator|जनरेटर/i.test(lower)
            ? "generator"
            : "all";
    const radiusKm = /\b5\s*(km|किमी)\b/i.test(lower) ? "5" : "10";
    const view = /map|नक्श|नकाशा/i.test(lower) ? "map" : undefined;

    raw.push({ type: "NAVIGATE", screenId: "rentals", fieldId });
    raw.push({ type: "APPLY_RENTAL_FILTER", category, radiusKm, view });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "rentals",
      targetId: "rental_listings",
      instruction: localizedInstruction(
        lang,
        `Showing ${category === "all" ? "equipment" : category} sorted nearest within ${radiusKm} km.`,
        `${radiusKm} किमी के अंदर सबसे पास के उपकरण दिखाए जा रहे हैं।`,
        `${radiusKm} किमीच्या आत सर्वात जवळची अवजारे दाखवत आहे.`,
        `${radiusKm} km ke andar sabse paas ke options yahan dikh rahe hain.`
      ),
      arrowDirection: "down",
    });
  }

  // 8. Crop Comparison + Safe Prefill
  if (!handledCommand && /(compare|suitable|crop|fasal|soybean|rice|dhaan|onion|kanda|फसल|पीक)/i.test(lower) &&
      /(open|show|compare|dikhao|khol|prefill|select|check|चुनें|तुलना|दाखवा)/i.test(lower)) {
    handledCommand = true;
    const cropId = /soybean|सोयाबीन/i.test(lower)
      ? "soybean"
      : /onion|kanda|pyaj|कांदा|प्याज/i.test(lower)
        ? "onion"
        : /cotton|kapas|कपास|कापूस/i.test(lower)
          ? "cotton"
          : /rice|dhaan|dhan|paddy|धान|भात/i.test(lower)
            ? "rice"
            : undefined;
    raw.push({ type: "NAVIGATE", screenId: "compare", fieldId });
    if (cropId) {
      raw.push({
        type: "PREFILL_FORM",
        screenId: "compare",
        formId: "crop_compare",
        values: { cropId, season: snapshot.field.season },
        requiresReview: true,
      });
    }
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "compare",
      targetId: "compare_results_list",
      instruction: localizedInstruction(
        lang,
        "Compare suitability, water needs, and missing soil checks here.",
        "यहाँ फसल उपयुक्तता, पानी की जरूरत और बाकी जांच देखें।",
        "येथे पीक उपयुक्तता, पाण्याची गरज आणि राहिलेल्या चाचण्या पहा.",
        "Yahan crop suitability, paani ki zaroorat aur missing checks dekhein."
      ),
      arrowDirection: "down",
    });
  }

  // 9. Budget Planner + Safe Prefill
  if (!handledCommand && /(budget|kharcha|profit|loss|break.?even|बजट|नफा|खर्च)/i.test(lower)) {
    handledCommand = true;
    const cropId = /soybean|सोयाबीन/i.test(lower)
      ? "soybean"
      : /onion|kanda|कांदा/i.test(lower)
        ? "onion"
        : /rice|dhaan|धान|भात/i.test(lower)
          ? "rice"
          : undefined;
    raw.push({ type: "NAVIGATE", screenId: "budget", fieldId });
    if (cropId) {
      raw.push({
        type: "PREFILL_FORM",
        screenId: "budget",
        formId: "budget_plan",
        values: { cropId },
        requiresReview: true,
      });
    }
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "budget",
      targetId: "budget_plan_form",
      instruction: localizedInstruction(
        lang,
        "Review your input costs and break-even price before saving.",
        "बजट सहेजने से पहले लागत और ब्रेक-ईवन कीमत जांचें।",
        "बजेट जतन करण्यापूर्वी खर्च आणि ब्रेक-ईव्हन किंमत तपासा.",
        "Save karne se pehle kharch aur break-even price check karein."
      ),
      arrowDirection: "down",
    });
  }

  // 10. Weather Forecast Navigation
  if (!handledCommand && /(mausam|baarish|barish|rain|weather|havaman|forecast|पाऊस|हवामान|बारिश|मौसम)/i.test(lower)) {
    handledCommand = true;
    raw.push({ type: "NAVIGATE", screenId: "weather", fieldId });
    raw.push({
      type: "HIGHLIGHT_COMPONENT",
      screenId: "weather",
      targetId: "weather_hourly_section",
      instruction: localizedInstruction(
        lang,
        "Check today's hourly rain window and 7-day forecast here.",
        "यहाँ आज का घंटेवार और 7-दिन का मौसम पूर्वानुमान देखें।",
        "येथे आजचा तासानुसार आणि ७ दिवसांचा हवामान अंदाज पहा.",
        "Yahan aaj ka hourly aur 7-day weather forecast dekhein."
      ),
      arrowDirection: "down",
    });
  }

  // Always offer spoken feedback when an agent action is triggered
  if (raw.length > 0 && answerText.trim()) {
    raw.push({
      type: "SPEAK_RESPONSE",
      text: answerText.slice(0, 580),
      locale: toSpeechLocale(lang, preferredLocale),
    });
  }

  const sanitized = sanitizeAgentActions(raw, validationContext);
  return { ...sanitized, handledCommand };
}
