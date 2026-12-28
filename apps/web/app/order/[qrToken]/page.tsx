"use client";

import { combineAllergenSummaries, type AllergenSummary as AllergenInfo } from "@nodedr-restaurant/types";
import { AllergenSummary } from "@/components/allergens/allergen-summary";
import {
  ArrowLeft,
  Banknote,
  BellRing,
  Check,
  CheckCircle2,
  ChefHat,
  CreditCard,
  Headphones,
  Home,
  Leaf,
  MapPin,
  MessageSquare,
  Minus,
  MoreHorizontal,
  PhoneCall,
  Plus,
  Receipt,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Sparkles,
  UtensilsCrossed,
  Wifi,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { use, useEffect, useMemo, useRef, useState } from "react";
import { copyText } from "@/lib/copy";
import { PauseBadge } from "@/components/menu/pause-badge";
import { useMenuPauseLabels } from "@/hooks/use-menu-pauses";
import { withReportedMenuPauses } from "@/lib/menu-pauses";
import { RatingCard } from "@/components/order/rating-card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { ModifierPickerDialog } from "@/components/pos/modifier-picker-dialog";
import { PopBurst } from "@/components/order/pop-burst";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/lib/i18n/context";
import { LOCALE_TAGS } from "@/lib/i18n/locales";
import { api, ApiError } from "@/lib/api";
import { playSuccessChime, vibrateSuccess } from "@/lib/celebrate";
import { formatCurrency } from "@/lib/format";
import { toInclusivePrice } from "@/lib/pricing-preview";
import { uuid } from "@/lib/uuid";

interface PublicMenuItem {
  allergenInformation?: AllergenInfo;
  id: string;
  name: string;
  description: string | null;
  imageUrl?: string | null;
  price: string;
  soldByWeight?: boolean;
  weightPricePerKg?: string | null;
  comboMinSelect?: number;
  comboMaxSelect?: number;
  comboComponents?: { componentItemId: string; componentItem: { name: string } }[];
  taxRatePercent: string;
  pausedUntil: string | null;
  isVeg: boolean;
  modifierGroups: {
    modifierGroup: {
      id: string;
      name: string;
      minSelect: number;
      maxSelect: number;
      isRequired: boolean;
      modifiers: { allergenInformation?: AllergenInfo; id: string; name: string; priceAdjustment: string; isDefault: boolean }[];
    };
  }[];
}

// One cart line = an item plus its chosen options; the same item with
// different options is a separate line.
interface CartLine {
  key: string;
  menuItemId: string;
  modifierIds: string[];
  label: string;
  unitPrice: number;
  quantity: number;
  weightGrams?: number;
  grossWeightGrams?: number;
  tareWeightGrams?: number;
  comboSelections?: { componentItemId: string; quantity: number }[];
}

interface PublicStatus {
  order: {
    id: string;
    orderNumber?: string;
    status: string;
    acceptance?: string;
    paid: boolean;
    payIntent?: "CASH" | "ONLINE" | null;
    heldForPayment?: boolean;
    paymentRequestedAt?: string | null;
    paymentRequestMethod?: "CASH" | "CARD" | "MPESA" | null;
    kitchen: "WAITING_PAYMENT" | "SENT" | "NEW" | "PREPARING" | "READY" | "SERVED";
    lastPayment?: "CREATED" | "SUCCEEDED" | "FAILED" | "EXPIRED" | "NEEDS_REVIEW" | null;
    paged: boolean;
    totalAmount?: string | number;
    items?: { id: string; nameSnapshot: string; quantity: number; lineTotal?: string | number; status: string }[];
  } | null;
  openRequests: ("WAITER" | "BILL")[];
}

// What the request-payment endpoint answers. Cash/card stop at `ok`; M-Pesa
// also returns the gateway payment (no checkoutUrl — it is a push) whose
// status this page then polls until the guest enters their PIN.
interface PaymentRequestResult {
  ok: boolean;
  method: "CASH" | "CARD" | "MPESA";
  payment?: {
    id: string;
    providerRef: string | null;
    type: "hosted" | "push";
    status: string;
    amountMinor: number;
    currency: string;
  };
}

const ITEM_STATUS_LABEL: Record<string, string> = {
  NEW: "order.received",
  ACCEPTED: "order.received",
  PREPARING: "order.preparing",
  READY: "order.ready",
  SERVED: "order.served",
  CANCELLED: "order.cancelled",
};

interface PublicMenuCategory {
  id: string;
  name: string;
  items: PublicMenuItem[];
}

interface PublicMenuResponse {
  branchName: string;
  timezone: string;
  currency: string;
  taxMode: "INCLUSIVE" | "EXCLUSIVE";
  serviceChargePercent?: string;
  serviceChargeFlat?: string;
  tableName: string;
  categories: PublicMenuCategory[];
  payments?: { cash: boolean; online: boolean; mpesa?: boolean };
  session?: { required: boolean };
  wifi?: { ssid: string | null; password: string | null; qrUrl: string | null };
}

export default function PublicMenuPage({
  params,
}: {
  params: Promise<{ qrToken: string }>;
}) {
  const { qrToken } = use(params);
  const { t, locale } = useI18n();
  const nameStorageKey = `qr-guest-name:${qrToken}`;
  const [cart, setCart] = useState<CartLine[]>([]);
  const [pickerItem, setPickerItem] = useState<PublicMenuItem | null>(null);
  const queryClient = useQueryClient();
  const [placed, setPlaced] = useState<{ orderNumber: string } | null>(null);
  const [guestName, setGuestName] = useState("");
  const [payChoice, setPayChoice] = useState<"CASH" | "ONLINE">("CASH");
  const [payError, setPayError] = useState<string | null>(null);
  // One key per basket + payment choice, kept across retries so a double tap or a dropped connection cannot make a second order.
  const attempt = useRef<{ sig: string; key: string } | null>(null);
  // The table code the staff gave the guest is traded for a grant kept only in this tab. Old or copied QR photos have none.
  const sKey = `table-session:${qrToken}`;
  const [grant, setGrant] = useState<string | null>(null);
  // A verified tag tap (see /t/[ref]) is a short-lived proof of being at THIS table. The first order opens the table and the
  // server then hands back a normal session grant, which replaces it.
  const aKey = `table-access:${qrToken}`;
  const [access, setAccess] = useState<string | null>(null);
  const grantRef = useRef<string | null>(null); // the newest grant, readable in the same tick it arrives (payment starts right after the order)
  const [codeDraft, setCodeDraft] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);
  // This phone's stable device id for the seated-table pass binding (kept
  // per browser; the server stores only its hash-equivalent for matching).
  const deviceIdRef = useRef<string | null>(null);
  const deviceId = (): string | null => {
    if (deviceIdRef.current) return deviceIdRef.current;
    try {
      let id = localStorage.getItem("table-device-id");
      if (!id) {
        id = uuid();
        localStorage.setItem("table-device-id", id);
      }
      deviceIdRef.current = id;
      return id;
    } catch {
      return null;
    }
  };
  const [activeTab, setActiveTab] = useState<"menu" | "wifi" | "call" | "feedback" | "order">("menu");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedWifi, setSelectedWifi] = useState<string>("restaurant");
  const [wifiConnected, setWifiConnected] = useState(false);
  const [callSentNote, setCallSentNote] = useState<string | null>(null);
  const [quickRating, setQuickRating] = useState(5);
  const [quickFeedbackSent, setQuickFeedbackSent] = useState(false);
  const [guestPhone, setGuestPhone] = useState("");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [orderSentPopup, setOrderSentPopup] = useState<{ orderNumber: string } | null>(null);
  const [reviewPopupOpen, setReviewPopupOpen] = useState(false);
  const reviewShownForOrderRef = useRef<string | null>(null);

  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const coordsRef = useRef<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const autoLocatedRef = useRef(false);

  const requestLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationError("Location access is not supported by this browser.");
      return;
    }
    setLocating(true);
    setLocationError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        coordsRef.current = next;
        setCoords(next);
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setLocationError(err.message || "Location permission was denied.");
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const hdr = (): RequestInit => {
    const g = grantRef.current ?? grant;
    const headers: Record<string, string> = {};
    if (g) headers["X-Table-Session"] = g;
    if (access) headers["X-Table-Access"] = access;
    const d = typeof window === "undefined" ? null : deviceId();
    if (d) headers["X-Table-Device"] = d;
    if (coordsRef.current) {
      headers["X-User-Lat"] = String(coordsRef.current.lat);
      headers["X-User-Lng"] = String(coordsRef.current.lng);
    }
    return Object.keys(headers).length ? { headers } : {};
  };
  // Seated-table scan join: trades the table QR for a device-bound pass.
  const ensureSession = async (): Promise<boolean> => {
    if (!data?.session?.required || grantRef.current || access) return true;
    try {
      const r = await api.post<{ token: string }>(
        `/public/menu/${qrToken}/session/scan`,
        { deviceId: deviceId() },
        hdr(),
      );
      try { sessionStorage.setItem(sKey, r.token); } catch { /* storage blocked */ }
      grantRef.current = r.token;
      setGrant(r.token);
      setSessionMsg(null);
      return true;
    } catch {
      return false;
    }
  };

  const joinByScanTap = async () => {
    setJoining(true);
    setCodeError(null);
    const ok = await ensureSession();
    if (!ok) setCodeError("order.invalidCode");
    setJoining(false);
  };
  const lostSession = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : undefined;
    if (code === "TABLE_SESSION_REQUIRED" || code === "TABLE_SESSION_EXPIRED") {
      try { sessionStorage.removeItem(sKey); sessionStorage.removeItem(aKey); } catch { /* storage blocked */ }
      grantRef.current = null;
      setGrant(null);
      setAccess(null);
      setSessionMsg(e instanceof ApiError ? e.message : "order.sessionEnded");
      return true;
    }
    return false;
  };
  const joinTable = async () => {
    setJoining(true);
    setCodeError(null);
    try {
      const r = await api.post<{ token: string }>(`/public/menu/${qrToken}/session`, { code: codeDraft });
      try { sessionStorage.setItem(sKey, r.token); } catch { /* storage blocked: the grant lives in memory only */ }
      grantRef.current = r.token;
      setGrant(r.token);
      setSessionMsg(null);
      setCodeDraft("");
    } catch (e) {
      setCodeError(e instanceof ApiError ? e.message : "order.invalidCode");
    }
    setJoining(false);
  };
  // A phone that scanned the rotating QR on the table screen arrives with ?j=<short-lived token>: trade it for this
  // phone's own grant, then take the token out of the address bar so it is not bookmarked or shared.
  const joinToken = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("j");
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!joinToken) return;
    let alive = true;
    (async () => {
      try {
        const r = await api.post<{ token: string }>(`/public/menu/${qrToken}/session`, { joinToken });
        if (!alive) return;
        try { sessionStorage.setItem(sKey, r.token); } catch { /* storage blocked */ }
        grantRef.current = r.token;
        setGrant(r.token);
        setSessionMsg(null);
      } catch (e) {
        if (alive) setScanMsg(e instanceof ApiError ? e.message : "order.joinFailed");
      }
      try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [nameDraft, setNameDraft] = useState("");

  // Read any name saved earlier this session after mount, not in the state
  // initializer — sessionStorage isn't available during server rendering,
  // so reading it there would make the client's first render disagree with
  // the server-rendered HTML. This is the legitimate exception the
  // set-state-in-effect rule carves out for genuine external-system reads
  // (a browser storage API unavailable until after hydration), not the
  // derive-state-from-already-available-data anti-pattern it otherwise
  // flags.
  useEffect(() => {
    try {
      const g = sessionStorage.getItem(sKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (g) { grantRef.current = g; setGrant(g); }
      const a = sessionStorage.getItem(aKey);
      if (a) setAccess(a);
    } catch { /* storage blocked */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(nameStorageKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved) setGuestName(saved);
    } catch {
      // Storage can be blocked (private mode / embedded webview); the menu
      // still works with in-memory state only.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (placed) {
      vibrateSuccess();
      playSuccessChime();
    }
  }, [placed]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["public-menu", qrToken, coords?.lat, coords?.lng],
    queryFn: () => {
      const qs = coords
        ? `?lat=${encodeURIComponent(coords.lat)}&lng=${encodeURIComponent(coords.lng)}`
        : "";
      return api.get<PublicMenuResponse>(`/public/menu/${qrToken}${qs}`);
    },
    retry: false,
    refetchInterval: (query) => query.state.data && !placed ? 15_000 : false,
  });

  const geoBlockedCode =
    error instanceof ApiError &&
    (error.code === "GEOFENCE_LOCATION_REQUIRED" || error.code === "GEOFENCE_OUT_OF_RANGE")
      ? error.code
      : null;

  useEffect(() => {
    if (geoBlockedCode === "GEOFENCE_LOCATION_REQUIRED" && !autoLocatedRef.current) {
      autoLocatedRef.current = true;
      requestLocation();
    }
  }, [geoBlockedCode]);

  useEffect(() => {
    if (data?.session?.required && !grantRef.current && !access) {
      void ensureSession();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.session?.required]);
  const menuItems = useMemo(() => data?.categories.flatMap((category) => category.items), [data]);
  const pauseLabels = useMenuPauseLabels(menuItems, data?.timezone);
  const hasPaused = cart.some((line) => pauseLabels.has(line.menuItemId));
  const formatPrice = (amount: number | string) => formatCurrency(amount, data?.currency, LOCALE_TAGS[locale]);
  const displayPrice = (item: PublicMenuItem, extra = 0) =>
    toInclusivePrice(
      Number(item.price) + extra,
      Number(item.taxRatePercent ?? 0),
      data?.taxMode ?? "INCLUSIVE",
    );

  // Live status of the table's tab and any pending waiter/bill request.
  const { data: status } = useQuery({
    queryKey: ["public-status", qrToken, grant],
    queryFn: () => api.get<PublicStatus>(`/public/menu/${qrToken}/status`,
      grant ? hdr() : undefined),
    refetchInterval: 8000,
    enabled: !!data,
  });

  const [callError, setCallError] = useState<string | null>(null);
  const requestService = useMutation({
    mutationFn: async (input: { type: "WAITER" | "BILL"; service: "WAITER" | "CHEF" | "CLEAN" | "BILL" | "HELP" }) => {
      await ensureSession();
      return api.post(`/public/menu/${qrToken}/request`, input, hdr());
    },
    onError: (e) => {
      lostSession(e);
      setCallError(e instanceof ApiError ? e.message : "Could not send request. Please try again.");
    },
    onSuccess: () => {
      setCallError(null);
      queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] });
    },
  });

  // "Request bill": cash or card notify the waiter; M-Pesa actually charges
  // the bill through the restaurant's gateway (an STK push to the guest's
  // phone, with no page to visit).
  const [billOpen, setBillOpen] = useState(false);
  const [billFormat, setBillFormat] = useState<"DIGITAL" | "HARD_COPY">("DIGITAL");
  // The M-Pesa steps inside that same dialog: choose the method -> type the
  // phone -> wait for the PIN. The order is only paid once Daraja confirms it.
  const [mpesaEntry, setMpesaEntry] = useState(false);
  const [mpesaPhone, setMpesaPhone] = useState("");
  const [mpesaWait, setMpesaWait] = useState<{ paymentId: string; phone: string } | null>(null);
  const requestPayment = useMutation({
    mutationFn: (input: { method: "CASH" | "CARD" | "MPESA" | "ONLINE"; billFormat?: "DIGITAL" | "HARD_COPY"; simulate?: boolean; phone?: string }) => {
      const orderId = status?.order?.id;
      if (!orderId) throw new Error("no order");
      return api.post<PaymentRequestResult>(
        `/public/menu/${qrToken}/orders/${orderId}/request-payment`,
        { ...input, origin: typeof window === "undefined" ? undefined : window.location.origin },
        hdr(),
      );
    },
    onError: (e) => { lostSession(e); },
    onSuccess: (result, input) => {
      if (input.method === "MPESA" && result.payment) {
        // Keep the dialog on the "enter your PIN" step: nothing is paid yet.
        setMpesaWait({ paymentId: result.payment.id, phone: mpesaPhone.trim() });
      } else {
        setBillOpen(false);
      }
      void queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] });
    },
  });
  // A push payment has no page to return to, so ask its status until it is
  // paid, cancelled or timed out. The server checks Daraja (and settles the
  // bill) before answering, which is also how this page learns it was paid.
  const mpesaPoll = useQuery({
    queryKey: ["mpesa-payment", mpesaWait?.paymentId],
    queryFn: () => api.get<{ status: string; test?: boolean }>(`/payment-gateways/return-status/${mpesaWait!.paymentId}`),
    enabled: !!mpesaWait,
    refetchInterval: (query) => {
      const s = query.state.data?.status;
      return s && s !== "CREATED" ? false : 4000;
    },
  });
  const mpesaStatus = mpesaWait ? mpesaPoll.data?.status ?? "CREATED" : null;
  useEffect(() => {
    if (mpesaStatus === "SUCCEEDED") {
      void queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] });
    }
  }, [mpesaStatus, queryClient, qrToken]);
  // Every way out of the bill dialog lands here, so a paid, failed or still-
  // waiting M-Pesa step never lingers into the next time it is opened.
  const closeBill = () => {
    setBillOpen(false);
    setMpesaEntry(false);
    setMpesaWait(null);
    setMpesaPhone("");
    requestPayment.reset();
  };

  // Only offer what the restaurant actually runs: M-Pesa needs it to be the
  // active gateway, otherwise the server would refuse the push.
  const billMethods = [
    { method: "CASH" as const, label: "order.payCash", Icon: Banknote },
    { method: "CARD" as const, label: "order.payCard", Icon: CreditCard },
    ...(data?.payments?.mpesa
      ? [{ method: "MPESA" as const, label: "order.payMpesa", Icon: Smartphone }]
      : []),
  ];

  const startOnlinePayment = async (orderId: string) => {
    setPayError(null);
    try {
      const pay = await api.post<{ checkoutUrl: string | null }>(`/public/menu/${qrToken}/orders/${orderId}/pay-online`, { origin: window.location.origin }, hdr());
      if (!pay.checkoutUrl) throw new Error("no link");
      window.location.href = pay.checkoutUrl;
    } catch (e) {
      setPayError(e instanceof ApiError ? e.message : "order.paymentPageFailed");
      void queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] });
    }
  };

  const payAtRegister = useMutation({
    mutationFn: (orderId: string) => api.post(`/public/menu/${qrToken}/orders/${orderId}/pay-cash`, undefined, hdr()),
    onSuccess: () => { setPayError(null); void queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] }); },
    onError: (e) => setPayError(e instanceof ApiError ? e.message : "order.changeFailed"),
  });

  const items = cart.map((l) => ({
    menuItemId: l.menuItemId,
    quantity: l.quantity,
    modifierIds: l.modifierIds,
    ...(l.weightGrams
      ? {
          weightGrams: l.weightGrams,
          ...(l.grossWeightGrams != null
            ? { grossWeightGrams: l.grossWeightGrams, tareWeightGrams: l.tareWeightGrams ?? 0 }
            : {}),
        }
      : {}),
    ...(l.comboSelections?.length ? { comboSelections: l.comboSelections } : {}),
  }));
  const orderRequest = {
    items,
    payment: payChoice,
    guestName: guestName || nameDraft.trim() || "Guest",
    ...(guestPhone || phoneDraft.trim() ? { guestPhone: guestPhone || phoneDraft.trim() } : {}),
  };
  const placeOrder = useMutation({
    mutationFn: (body: typeof orderRequest) => {
      const sig = JSON.stringify(body);
      if (!attempt.current || attempt.current.sig !== sig) attempt.current = { sig, key: uuid() };
      return api.post<{ id: string; orderNumber: string; ratingToken?: string; sessionGrant?: string }>(`/public/menu/${qrToken}/order`, { ...body, idempotencyKey: attempt.current.key }, hdr());
    },
    onError: (e) => {
      lostSession(e);
      if (e instanceof ApiError && e.code === "ITEM_UNAVAILABLE") {
        queryClient.setQueryData<PublicMenuResponse>(["public-menu", qrToken], (current) => withReportedMenuPauses(current, e.pausedItems));
        void queryClient.invalidateQueries({ queryKey: ["public-menu", qrToken] });
      }
    },
    onSuccess: async (order, request) => {
      attempt.current = null;
      if (order.sessionGrant) {
        // The order opened (or joined) the table: from now on this phone holds an ordinary session grant.
        try { sessionStorage.setItem(sKey, order.sessionGrant); sessionStorage.removeItem(aKey); } catch { /* storage blocked */ }
        grantRef.current = order.sessionGrant;
        setGrant(order.sessionGrant);
        setAccess(null);
      }
      try { if ((order as { ratingToken?: string }).ratingToken) localStorage.setItem(`rating-token:${order.id}`, (order as { ratingToken?: string }).ratingToken!); } catch { /* storage blocked */ }
      setCheckoutOpen(false);
      setCart([]);
      setOrderSentPopup({ orderNumber: order.orderNumber });
      setActiveTab("order");
      queryClient.invalidateQueries({ queryKey: ["public-status", qrToken] });
      if (request.payment === "ONLINE") await startOnlinePayment(order.id);
    },
  });
  // The previous attempt may already be on the table's tab. Retrying the same
  // basket and payment choice recovers its receipt with the same idempotency key.
  const retryUnknownOrder = placeOrder.isError && JSON.stringify(placeOrder.variables) === JSON.stringify(orderRequest) &&
    (!(placeOrder.error instanceof ApiError) || placeOrder.error.status >= 500);
  const blockedByPause = hasPaused && !retryUnknownOrder;

  const confirmName = () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    try {
      sessionStorage.setItem(nameStorageKey, trimmed);
    } catch {
      // Keep the name for this visit even when persistence is unavailable.
    }
    setGuestName(trimmed);
  };

  const cartCount = cart.reduce((sum, l) => sum + l.quantity, 0);
  const cartTotal = cart.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);
  // Mirror the server's service-charge quote (percent of the discounted
  // subtotal + flat; no discounts exist on this page) so the amount the
  // guest confirms is the amount the saved bill carries.
  const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
  const serviceCharge =
    cartTotal > 0
      ? round2((cartTotal * Number(data?.serviceChargePercent ?? 0)) / 100) +
        round2(Number(data?.serviceChargeFlat ?? 0))
      : 0;
  const quantityOfItem = (itemId: string) =>
    cart.filter((l) => l.menuItemId === itemId).reduce((sum, l) => sum + l.quantity, 0);

  const addLine = (
    item: PublicMenuItem,
    modifierIds: string[],
    label: string,
    extra: number,
    weightGrams?: number,
    weighing?: { grossWeightGrams: number; tareWeightGrams: number },
    comboSelections?: { componentItemId: string; quantity: number }[],
  ) => {
    if (pauseLabels.has(item.id)) return;
    const comboKey = comboSelections?.length
      ? `:${[...comboSelections]
          .sort((a, b) => a.componentItemId.localeCompare(b.componentItemId))
          .map((s) => `${s.componentItemId}x${s.quantity}`)
          .join(",")}`
      : "";
    const key = `${item.id}:${[...modifierIds].sort().join(",")}${comboKey}:${weightGrams ?? ""}:${weighing?.grossWeightGrams ?? ""}:${weighing?.tareWeightGrams ?? ""}`;
    // Weighed lines are quantity-1 by construction: each weighing is its
    // own line (the shared picker collects grams whenever the item is
    // sold by weight; the server prices per kg authoritatively).
    const unitPrice = weightGrams
      ? toInclusivePrice(
          Math.round((Number(item.weightPricePerKg ?? 0) * weightGrams) / 1000 * 100) / 100 + extra,
          Number(item.taxRatePercent ?? 0),
          data?.taxMode ?? "INCLUSIVE",
        )
      : displayPrice(item, extra);
    const lineLabel = weightGrams
      ? [label, `${weightGrams} g`].filter(Boolean).join(" · ")
      : label;
    setCart((prev) => {
      if (!weightGrams) {
        const existing = prev.find((l) => l.key === key);
        if (existing) return prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          key,
          menuItemId: item.id,
          modifierIds,
          label: lineLabel,
          unitPrice,
          quantity: 1,
          weightGrams,
          grossWeightGrams: weighing?.grossWeightGrams,
          tareWeightGrams: weighing?.tareWeightGrams,
          comboSelections,
        },
      ];
    });
  };
  const handleAdd = (item: PublicMenuItem) => {
    if (item.soldByWeight || (item.comboMaxSelect ?? 0) > 0 || item.modifierGroups.length > 0) setPickerItem(item);
    else addLine(item, [], "", 0);
  };
  const removeOne = (itemId: string) =>
    setCart((prev) => {
      const idx = [...prev].reverse().findIndex((l) => l.menuItemId === itemId);
      if (idx < 0) return prev;
      const at = prev.length - 1 - idx;
      return prev
        .map((l, i) => (i === at ? { ...l, quantity: l.quantity - 1 } : l))
        .filter((l) => l.quantity > 0);
    });

  useEffect(() => {
    if (status?.order?.paid && reviewShownForOrderRef.current !== status.order.id) {
      reviewShownForOrderRef.current = status.order.id;
      setReviewPopupOpen(true);
    }
  }, [status?.order?.paid, status?.order?.id]);

  if (geoBlockedCode || locationError) {
    return (
      <div lang={LOCALE_TAGS[locale]} className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#FDF9F4] px-6 text-center text-[#2B1810]">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FFF0E3] text-[#F97316]">
          <MapPin className="h-8 w-8" />
        </div>
        <p className="text-lg font-bold">
          {geoBlockedCode === "GEOFENCE_OUT_OF_RANGE"
            ? "Outside restaurant ordering zone"
            : "Location verification required"}
        </p>
        <p className="max-w-md text-sm text-[#7A6355]">
          {locationError ?? (error instanceof ApiError ? error.message : "Allow location access to verify you are within 200m of the restaurant.")}
        </p>
        <button
          type="button"
          onClick={() => {
            if (coordsRef.current) void refetch();
            else requestLocation();
          }}
          disabled={locating}
          className="mt-2 h-11 rounded-full bg-[#F97316] px-6 text-sm font-bold text-white shadow-sm hover:bg-[#EA650C] disabled:opacity-50"
        >
          {locating ? "Checking location…" : "Share location & retry"}
        </button>
      </div>
    );
  }

  if (error && (!data || (error instanceof ApiError && error.status === 404))) {
    return (
      <div lang={LOCALE_TAGS[locale]} className="flex min-h-screen flex-col items-center justify-center gap-2 bg-[#FDF9F4] px-6 text-center text-[#2B1810]">
        <UtensilsCrossed className="h-10 w-10 text-[#F97316]" />
        <p className="text-lg font-bold">{t("order.qrNotRecognized")}</p>
        <p className="text-sm text-[#7A6355]">
          {error instanceof ApiError && error.status !== 404 ? t(error.message) : t("order.askStaffForHelp")}
        </p>
      </div>
    );
  }

  const orderStages = [
    { key: "SENT", label: "Order Sent" },
    { key: "NEW", label: "Received" },
    { key: "PREPARING", label: "Preparing" },
    { key: "READY", label: "Ready" },
    { key: "SERVED", label: "Served" },
  ] as const;

  const currentStageIdx = (() => {
    const k = status?.order?.kitchen;
    if (!k) return 0;
    if (k === "WAITING_PAYMENT" || k === "SENT") return 0;
    if (k === "NEW") return 1;
    if (k === "PREPARING") return 2;
    if (k === "READY") return 3;
    if (k === "SERVED") return 4;
    return 0;
  })();

  const handleCheckoutClick = () => {
    if (!guestName.trim() || !guestPhone.trim()) {
      setNameDraft(guestName);
      setPhoneDraft(guestPhone);
      setCheckoutOpen(true);
      return;
    }
    placeOrder.mutate(orderRequest);
  };

  const visibleCategories =
    selectedCategory === "all"
      ? (data?.categories ?? [])
      : (data?.categories ?? []).filter((c) => c.id === selectedCategory);

  const wifiSsid = data?.wifi?.ssid || "Restaurant WiFi";
  const wifiPassword = data?.wifi?.password || "";
  const wifiQrUrl = data?.wifi?.qrUrl || null;
  const escapeWifi = (val: string) => val.replace(/([\\;,:"])/g, "\\$1");
  const autoWifiQrValue = `WIFI:T:${wifiPassword ? "WPA" : "nopass"};S:${escapeWifi(wifiSsid)};P:${escapeWifi(wifiPassword)};;`;

  const triggerCallService = (label: string, type: "WAITER" | "BILL", service: "WAITER" | "CHEF" | "CLEAN" | "BILL" | "HELP") => {
    setCallError(null);
    if (type === "BILL" && status?.order && !status.order.paid) {
      setBillOpen(true);
      return;
    }
    requestService.mutate(
      { type, service },
      { onSuccess: () => setCallSentNote(label) },
    );
  };

  return (
    <div lang={LOCALE_TAGS[locale]} className="relative min-h-screen bg-[#FDF9F4] text-[#2B1810] pb-36">
      <div className="mx-auto max-w-md min-h-screen bg-[#FDF9F4]">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex items-center justify-between bg-[#FDF9F4]/95 px-4 py-3 backdrop-blur">
          {activeTab === "menu" ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FFF0E3] text-[#F97316]">
                <ChefHat className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold leading-tight text-[#2B1810]">
                  {data?.branchName ?? "Restaurant"}
                </h1>
                <p className="text-[11px] font-medium text-[#8C6E5D]">
                  Good Food. Good Mood. · {data?.tableName}
                </p>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab("menu")}
              aria-label="Back to menu"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#2B1810] shadow-sm border border-[#F1E6DA]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}

          {activeTab !== "menu" && (
            <div className="text-center">
              <p className="text-sm font-bold text-[#2B1810]">{data?.branchName ?? "Restaurant"}</p>
              <p className="text-[10px] text-[#8C6E5D]">Good Food. Good Mood.</p>
            </div>
          )}

          {activeTab === "menu" ? (
            <div className="rounded-full bg-white px-1 py-0.5 shadow-sm border border-[#F1E6DA]">
              <LanguageSwitcher compact />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab("menu")}
              aria-label="Home"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#2B1810] shadow-sm border border-[#F1E6DA]"
            >
              <Home className="h-4 w-4" />
            </button>
          )}
        </header>

        {/* MENU TAB */}
        {activeTab === "menu" && (
          <main className="px-4 pb-6">
            {/* Hero Banner */}
            <div
              className="relative mb-4 overflow-hidden rounded-2xl bg-[#241610] p-5 text-white shadow-md"
              style={{
                backgroundImage: "linear-gradient(95deg, rgba(24,14,10,0.94) 48%, rgba(24,14,10,0.35) 100%), url('/menu/hero-banner.jpg')",
                backgroundSize: "cover",
                backgroundPosition: "center right",
              }}
            >
              <span className="inline-block rounded-full bg-[#F97316]/25 px-2.5 py-0.5 text-[11px] font-semibold text-[#FF9D5C]">
                {data?.tableName ?? "Dine-In"}
              </span>
              <h2 className="mt-2 max-w-[210px] text-xl font-extrabold leading-snug tracking-tight">
                Delicious Food Just a <span className="text-[#FF8A3D]">Scan</span> Away!
              </h2>
              <p className="mt-1 max-w-[195px] text-xs text-white/80">
                Explore our menu and place your order
              </p>
            </div>

            {/* Category Pills */}
            {!isLoading && data?.categories && (
              <div className="mb-5 flex gap-2 overflow-x-auto pb-1 no-scrollbar">
                <button
                  type="button"
                  onClick={() => setSelectedCategory("all")}
                  className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                    selectedCategory === "all"
                      ? "bg-[#F97316] text-white shadow-sm"
                      : "bg-white text-[#3D2419] border border-[#EDE0D4] hover:bg-[#FFF5EC]"
                  }`}
                >
                  All
                </button>
                {data.categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                      selectedCategory === cat.id
                        ? "bg-[#F97316] text-white shadow-sm"
                        : "bg-white text-[#3D2419] border border-[#EDE0D4] hover:bg-[#FFF5EC]"
                    }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            )}

            {isLoading ? (
              <div className="flex flex-col gap-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-24 rounded-2xl bg-white/70" />
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                {visibleCategories.map((category) => (
                  <section key={category.id} className="flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-base font-bold text-[#2B1810]">
                        <Leaf className="h-4 w-4 text-emerald-600" />
                        {category.name}
                      </h3>
                      {selectedCategory === "all" && (
                        <button
                          type="button"
                          onClick={() => setSelectedCategory(category.id)}
                          className="text-xs font-semibold text-[#8C6E5D] hover:text-[#F97316]"
                        >
                          View All →
                        </button>
                      )}
                    </div>

                    <div className="flex flex-col gap-3">
                      {category.items.map((item) => {
                        const quantity = quantityOfItem(item.id);
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 rounded-2xl border border-[#F1E6DA] bg-white p-3 shadow-xs"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-[#FFF0E3]">
                                {item.imageUrl ? (
                                  <img
                                    src={item.imageUrl}
                                    alt={item.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-[#F97316]">
                                    <UtensilsCrossed className="h-6 w-6" />
                                  </div>
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full border ${
                                      item.isVeg
                                        ? "border-emerald-600 bg-emerald-500"
                                        : "border-red-600 bg-red-500"
                                    }`}
                                  />
                                  <p className="truncate text-sm font-bold text-[#2B1810]">
                                    {item.name}
                                  </p>
                                </div>
                                <PauseBadge label={pauseLabels.get(item.id)} />
                                <AllergenSummary information={item.allergenInformation} compact />
                                {item.description && (
                                  <p className="mt-0.5 line-clamp-2 text-xs text-[#7A6355]">
                                    {item.description}
                                  </p>
                                )}
                                <span className="mt-1.5 block text-sm font-bold tabular-nums text-[#E8630A]">
                                  {item.soldByWeight
                                    ? `${formatPrice(toInclusivePrice(Number(item.weightPricePerKg ?? 0), Number(item.taxRatePercent ?? 0), data?.taxMode ?? "INCLUSIVE"))} / kg`
                                    : formatPrice(displayPrice(item))}
                                </span>
                              </div>
                            </div>

                            {quantity > 0 ? (
                              <div className="flex shrink-0 items-center gap-1 rounded-xl border border-[#FFD8B8] bg-[#FFF0E3] p-1">
                                <button
                                  type="button"
                                  className="flex h-7 w-7 items-center justify-center rounded-lg bg-white text-[#E8630A] shadow-xs"
                                  aria-label={t("order.decrease", { name: item.name })}
                                  onClick={() => removeOne(item.id)}
                                >
                                  <Minus className="h-3.5 w-3.5" />
                                </button>
                                <span className="w-5 text-center text-xs font-bold tabular-nums text-[#2B1810]">
                                  {quantity}
                                </span>
                                <button
                                  type="button"
                                  className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#F97316] text-white shadow-xs disabled:opacity-50"
                                  aria-label={t("order.increase", { name: item.name })}
                                  onClick={() => handleAdd(item)}
                                  disabled={pauseLabels.has(item.id)}
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                aria-label={`${t("order.add")} ${item.name}`}
                                onClick={() => handleAdd(item)}
                                disabled={pauseLabels.has(item.id)}
                                className="flex shrink-0 items-center gap-1.5 rounded-xl border border-[#FFD8B8] bg-[#FFF0E3] px-3 py-2 text-xs font-bold text-[#E8630A] transition-colors hover:bg-[#FFE3CA] disabled:opacity-50"
                              >
                                <ShoppingCart className="h-3.5 w-3.5" />
                                {t("order.add")}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </main>
        )}

        {/* WI-FI TAB */}
        {activeTab === "wifi" && (
          <main className="flex min-h-[calc(100vh-140px)] flex-col items-center justify-center px-4 py-6">
            <div className="w-full max-w-sm rounded-3xl border border-[#F1E6DA] bg-white p-6 text-center shadow-sm">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FFF0E3] text-[#F97316]">
                <Wifi className="h-6 w-6" />
              </div>
              <h2 className="text-xl font-extrabold text-[#2B1810]">Restaurant Wi-Fi</h2>

              <div className="mx-auto my-5 flex h-48 w-48 items-center justify-center rounded-2xl border border-[#F1E6DA] bg-white p-3">
                {wifiQrUrl ? (
                  <img src={wifiQrUrl} alt="Restaurant Wi-Fi QR" className="h-full w-full object-contain" />
                ) : (
                  <QRCodeSVG value={autoWifiQrValue} size={168} level="M" />
                )}
              </div>

              <div className="space-y-2 rounded-2xl bg-[#FDF9F4] p-4 text-left text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#7A6355]">User / Network</span>
                  <span className="font-bold text-[#2B1810]">{wifiSsid}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#7A6355]">Password</span>
                  <span className="font-mono font-bold text-[#2B1810]">
                    {wifiPassword || "Open (No Password)"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (wifiPassword) {
                    void copyText(wifiPassword).then(() => setWifiConnected(true));
                  } else {
                    setWifiConnected(true);
                  }
                }}
                className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#F97316] text-sm font-bold text-white shadow-md hover:bg-[#EA650C]"
              >
                <Wifi className="h-4 w-4" />
                {wifiConnected
                  ? wifiPassword
                    ? "Password Copied — Join Wi-Fi"
                    : "Ready to Connect"
                  : "Connect"}
              </button>
            </div>
          </main>
        )}

        {/* CALL SERVICES TAB */}
        {activeTab === "call" && (
          <main className="px-4 py-4">
            <div className="mb-5 text-center">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FFF0E3] text-[#F97316]">
                <BellRing className="h-7 w-7" />
              </div>
              <h2 className="text-2xl font-extrabold text-[#2B1810]">Call Services</h2>
              <p className="mt-1 text-sm text-[#7A6355]">Need something? Let us know!</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {[
                { label: "Call Waiter", sub: "Get our staff's attention", Icon: BellRing, type: "WAITER" as const, service: "WAITER" as const, iconBg: "bg-[#FFF0E3] text-[#F97316]" },
                { label: "Clean Table", sub: "Request table cleaning", Icon: Sparkles, type: "WAITER" as const, service: "CLEAN" as const, iconBg: "bg-emerald-50 text-emerald-600" },
                { label: "Request Bill", sub: "Get your bill instantly", Icon: Receipt, type: "BILL" as const, service: "BILL" as const, iconBg: "bg-blue-50 text-blue-600" },
                { label: "Call Help", sub: "For any assistance", Icon: Headphones, type: "WAITER" as const, service: "HELP" as const, iconBg: "bg-purple-50 text-purple-600" },
              ].map((svc) => (
                <button
                  key={svc.label}
                  type="button"
                  disabled={requestService.isPending}
                  onClick={() => triggerCallService(svc.label, svc.type, svc.service)}
                  className="relative flex flex-col items-center rounded-2xl border border-[#F1E6DA] bg-white p-4 text-center shadow-xs transition-transform active:scale-[0.98] disabled:opacity-60"
                >
                  <div className={`mb-3 flex h-14 w-14 items-center justify-center rounded-2xl ${svc.iconBg}`}>
                    <svc.Icon className="h-7 w-7" />
                  </div>
                  <p className="text-sm font-bold text-[#2B1810]">{svc.label}</p>
                  <p className="mt-1 text-[11px] leading-snug text-[#7A6355]">{svc.sub}</p>
                  <span className="mt-3 flex h-6 w-6 items-center justify-center rounded-full bg-[#F97316] text-xs font-bold text-white">
                    →
                  </span>
                </button>
              ))}
            </div>

            {callError && (
              <div role="alert" className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-3 text-center text-xs font-semibold text-red-700">
                {callError}
              </div>
            )}

            {(callSentNote || (status?.openRequests?.length ?? 0) > 0) && (
              <div className="mt-5 flex items-center gap-3 rounded-2xl border border-[#FFD8B8] bg-[#FFF0E3] p-4">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F97316] text-white">
                  <Check className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-bold text-[#2B1810]">Your request has been sent!</p>
                  <p className="text-xs text-[#7A6355]">
                    {callSentNote ? `${callSentNote}: ` : ""}Our team will be with you shortly.
                  </p>
                </div>
              </div>
            )}
          </main>
        )}

        {/* FEEDBACK TAB */}
        {activeTab === "feedback" && (
          <main className="px-4 py-4">
            <div className="mb-5 text-center">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FFF0E3] text-[#F97316]">
                <MessageSquare className="h-6 w-6" />
              </div>
              <h2 className="text-2xl font-extrabold text-[#2B1810]">Feedback</h2>
              <p className="mt-1 text-sm text-[#7A6355]">Tell us how your dining experience is going</p>
            </div>

            {status?.order ? (
              <div className="rounded-2xl border border-[#F1E6DA] bg-white p-4 shadow-xs">
                <RatingCard orderId={status.order.id} />
              </div>
            ) : (
              <div className="rounded-2xl border border-[#F1E6DA] bg-white p-5 shadow-xs">
                <p className="text-sm font-bold text-[#2B1810]">Rate your experience</p>
                <div className="mt-3 flex justify-center gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setQuickRating(star)}
                      className={`flex h-10 w-10 items-center justify-center rounded-xl text-lg font-bold ${
                        star <= quickRating
                          ? "bg-[#F97316] text-white"
                          : "bg-[#FFF0E3] text-[#8C6E5D]"
                      }`}
                    >
                      ★
                    </button>
                  ))}
                </div>
                {quickFeedbackSent ? (
                  <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-center text-xs font-semibold text-emerald-800">
                    Thank you for your {quickRating}-star feedback!
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => setQuickFeedbackSent(true)}
                    className="mt-4 h-11 w-full rounded-full bg-[#F97316] text-sm font-bold text-white"
                  >
                    Submit Feedback
                  </button>
                )}
              </div>
            )}
          </main>
        )}

        {/* ORDER STATUS & BILL TAB */}
        {activeTab === "order" && (
          <main className="px-4 py-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-extrabold text-[#2B1810]">Order Status & Bill</h2>
              <span className="rounded-full bg-[#FFF0E3] px-3 py-1 text-xs font-bold text-[#E8630A]">
                {data?.tableName}
              </span>
            </div>

            {status?.order ? (
              <>
                {/* Live Timeline */}
                <div className="rounded-2xl border border-[#F1E6DA] bg-white p-4 shadow-xs">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-[#2B1810]">
                      {status.order.orderNumber
                        ? t("order.orderNumber", { number: status.order.orderNumber })
                        : "Live Order"}
                    </p>
                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      status.order.paid
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-[#FFF0E3] text-[#E8630A]"
                    }`}>
                      {status.order.paid ? "Paid" : "Payment Pending"}
                    </span>
                  </div>

                  {status.order.paged && (
                    <p role="alert" className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900">
                      {t("order.collect")}
                    </p>
                  )}

                  {/* Timeline Steps */}
                  <div className="mt-4 flex items-center justify-between gap-1">
                    {orderStages.map((stage, idx) => {
                      const done = idx <= currentStageIdx;
                      const current = idx === currentStageIdx;
                      return (
                        <div key={stage.key} className="flex flex-1 flex-col items-center text-center">
                          <div
                            className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                              done
                                ? "bg-[#F97316] text-white"
                                : "bg-[#F5ECE2] text-[#8C6E5D]"
                            } ${current ? "ring-4 ring-[#F97316]/20" : ""}`}
                          >
                            {done ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                          </div>
                          <span className={`mt-1.5 text-[10px] font-semibold leading-tight ${
                            done ? "text-[#2B1810]" : "text-[#8C6E5D]"
                          }`}>
                            {stage.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Bill & Items */}
                <div className="rounded-2xl border border-[#F1E6DA] bg-white p-4 shadow-xs">
                  <p className="text-sm font-bold text-[#2B1810]">Order Items & Bill</p>
                  {status.order.items && (
                    <ul className="mt-3 divide-y divide-[#F5ECE2] text-sm">
                      {status.order.items.map((i) => (
                        <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                          <div>
                            <p className="font-semibold text-[#2B1810]">
                              {i.quantity} × {i.nameSnapshot}
                            </p>
                            <p className="text-[11px] text-[#7A6355]">
                              {Object.hasOwn(ITEM_STATUS_LABEL, i.status) ? t(ITEM_STATUS_LABEL[i.status]) : i.status}
                            </p>
                          </div>
                          {i.lineTotal != null && (
                            <span className="font-bold tabular-nums text-[#2B1810]">
                              {formatPrice(i.lineTotal)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {status.order.totalAmount != null && (
                    <div className="mt-3 flex items-center justify-between border-t border-[#F1E6DA] pt-3 text-base font-extrabold text-[#2B1810]">
                      <span>Total Bill</span>
                      <span className="tabular-nums text-[#E8630A]">
                        {formatPrice(status.order.totalAmount)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Quick Actions */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setActiveTab("menu")}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-full border border-[#FFD8B8] bg-[#FFF0E3] text-xs font-bold text-[#E8630A]"
                  >
                    <Plus className="h-4 w-4" />
                    Add More Items
                  </button>
                  <button
                    type="button"
                    disabled={requestService.isPending}
                    onClick={() => triggerCallService("Call Waiter", "WAITER", "WAITER")}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-full border border-[#F1E6DA] bg-white text-xs font-bold text-[#2B1810]"
                  >
                    <BellRing className="h-4 w-4 text-[#F97316]" />
                    Call Waiter
                  </button>
                </div>

                {!status.order.paid && (
                  <div className="space-y-2">
                    {status.order.payIntent === "ONLINE" && (
                      <button
                        type="button"
                        onClick={() => void startOnlinePayment(status.order!.id)}
                        className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#F97316] text-sm font-bold text-white shadow-sm"
                      >
                        <CreditCard className="h-4 w-4" />
                        {t("order.payNow")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!!status.order.paymentRequestedAt && status.order.paymentRequestMethod !== "MPESA"}
                      onClick={() => setBillOpen(true)}
                      className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#2B1810] text-sm font-bold text-white shadow-sm disabled:opacity-50"
                    >
                      <Receipt className="h-4 w-4" />
                      {status.order.paymentRequestedAt && status.order.paymentRequestMethod !== "MPESA"
                        ? t("order.billRequested")
                        : t("order.requestBill")}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-2xl border border-[#F1E6DA] bg-white p-6 text-center shadow-xs">
                <UtensilsCrossed className="mx-auto h-8 w-8 text-[#F97316]" />
                <p className="mt-2 text-sm font-bold text-[#2B1810]">No active order yet</p>
                <p className="mt-1 text-xs text-[#7A6355]">
                  Add dishes from the menu to start your order.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab("menu")}
                  className="mt-4 h-10 rounded-full bg-[#F97316] px-6 text-xs font-bold text-white"
                >
                  Browse Menu
                </button>
              </div>
            )}
          </main>
        )}

      <Dialog
        open={billOpen}
        onOpenChange={(open) => {
          if (open) setBillOpen(true);
          else closeBill();
        }}
      >
        <DialogContent className="max-w-sm bg-[#FDF9F4] text-[#2B1810]">
          <DialogHeader>
            <DialogTitle className="text-[#2B1810]">
              {mpesaEntry || mpesaWait ? t("order.payMpesa") : "Request Bill & Pay"}
            </DialogTitle>
            <DialogDescription className="text-[#7A6355]">
              {mpesaEntry || mpesaWait
                ? t("order.mpesaPhoneHint")
                : "Choose how you want your bill and how you'd like to pay."}
            </DialogDescription>
          </DialogHeader>

          {mpesaWait ? (
            mpesaStatus === "SUCCEEDED" ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <CheckCircle2 className="h-9 w-9 text-success" />
                <p role="status" className="text-base font-semibold text-foreground">{t("order.paymentReceived")}</p>
                {mpesaPoll.data?.test && (
                  <p className="text-xs text-warning">{t("order.testPaymentNoCharge")}</p>
                )}
                <Button className="mt-1 h-11 w-full" onClick={closeBill}>{t("order.done")}</Button>
              </div>
            ) : mpesaStatus === "EXPIRED" || mpesaStatus === "FAILED" ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <p role="alert" className="text-sm text-destructive">{t("order.mpesaNotCompleted")}</p>
                <Button
                  className="mt-1 h-11 w-full"
                  onClick={() => {
                    requestPayment.reset();
                    setMpesaWait(null);
                  }}
                >
                  {t("order.tryAgain")}
                </Button>
              </div>
            ) : mpesaStatus === "NEEDS_REVIEW" ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <p role="alert" className="text-sm text-destructive">{t("order.chargeUnmatched")}</p>
                <Button variant="outline" className="mt-1 h-11 w-full" onClick={closeBill}>{t("order.close")}</Button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center">
                <Smartphone className="h-8 w-8 text-primary" aria-hidden />
                <p role="status" aria-live="polite" className="text-sm font-medium text-foreground">
                  {t("order.mpesaWaiting", { phone: mpesaWait.phone })}
                </p>
                <Button variant="outline" size="sm" className="mt-1" onClick={closeBill}>
                  {t("order.close")}
                </Button>
              </div>
            )
          ) : mpesaEntry ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                requestPayment.mutate({ method: "MPESA", phone: mpesaPhone });
              }}
            >
              <div className="flex flex-col gap-1.5 text-left">
                <Label htmlFor="mpesa-phone">{t("order.mpesaPhone")}</Label>
                <Input
                  id="mpesa-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="254712345678"
                  maxLength={15}
                  value={mpesaPhone}
                  onChange={(e) => setMpesaPhone(e.target.value)}
                />
              </div>
              <Button
                type="submit"
                className="h-11"
                disabled={requestPayment.isPending || mpesaPhone.replace(/\D/g, "").length < 9}
              >
                {requestPayment.isPending ? t("order.sendingRequest") : t("order.sendMpesaRequest")}
              </Button>
              <Button type="button" variant="ghost" className="h-9" onClick={() => setMpesaEntry(false)}>
                {t("order.back")}
              </Button>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Bill Copy Preference */}
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-[#7A6355]">
                  Bill Copy
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setBillFormat("DIGITAL")}
                    className={`rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                      billFormat === "DIGITAL"
                        ? "border-[#F97316] bg-[#FFF0E3] font-bold text-[#2B1810]"
                        : "border-[#EDE0D4] bg-white text-[#7A6355]"
                    }`}
                  >
                    <p className="font-bold">Digital Bill</p>
                    <p className="mt-0.5 text-[10px]">
                      {guestPhone ? `To ${guestPhone}` : "On same number"}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillFormat("HARD_COPY")}
                    className={`rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                      billFormat === "HARD_COPY"
                        ? "border-[#F97316] bg-[#FFF0E3] font-bold text-[#2B1810]"
                        : "border-[#EDE0D4] bg-white text-[#7A6355]"
                    }`}
                  >
                    <p className="font-bold">Hard Copy</p>
                    <p className="mt-0.5 text-[10px]">Printed at table</p>
                  </button>
                </div>
              </div>

              {/* Payment Option 1: Online Payment (Simulated / UPI / Bank) */}
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-[#7A6355]">
                  Option 1 — Online Payment
                </p>
                <button
                  type="button"
                  disabled={requestPayment.isPending}
                  onClick={() =>
                    requestPayment.mutate({
                      method: "ONLINE",
                      billFormat,
                      simulate: true,
                    })
                  }
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#F97316] text-sm font-bold text-white shadow-sm hover:bg-[#EA650C] disabled:opacity-50"
                >
                  <Smartphone className="h-4 w-4" />
                  Pay Online Now (UPI / Bank — Simulate)
                </button>
              </div>

              {/* Payment Option 2: Cash / Card at Table */}
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-[#7A6355]">
                  Option 2 — Cash or Card (Waiter comes to table)
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={requestPayment.isPending}
                    onClick={() => requestPayment.mutate({ method: "CASH", billFormat })}
                    className="flex h-16 flex-col items-center justify-center gap-1 rounded-2xl border border-[#F1E6DA] bg-white text-xs font-bold text-[#2B1810] hover:border-[#F97316] disabled:opacity-50"
                  >
                    <Banknote className="h-5 w-5 text-[#F97316]" />
                    Cash
                  </button>
                  <button
                    type="button"
                    disabled={requestPayment.isPending}
                    onClick={() => requestPayment.mutate({ method: "CARD", billFormat })}
                    className="flex h-16 flex-col items-center justify-center gap-1 rounded-2xl border border-[#F1E6DA] bg-white text-xs font-bold text-[#2B1810] hover:border-[#F97316] disabled:opacity-50"
                  >
                    <CreditCard className="h-5 w-5 text-[#F97316]" />
                    Card Machine
                  </button>
                </div>
              </div>
            </div>
          )}

          {requestPayment.isPending && !mpesaEntry && !mpesaWait && (
            <p role="status" className="text-center text-sm text-muted-foreground">{t("order.sendingRequest")}</p>
          )}
          {requestPayment.isError && !mpesaWait && (
            <p role="alert" className="text-center text-sm text-destructive">
              {requestPayment.error instanceof ApiError ? t(requestPayment.error.message) : t("order.paymentRequestFailed")}
            </p>
          )}
        </DialogContent>
      </Dialog>

      <ModifierPickerDialog
        item={(() => {
          const found = data?.categories.flatMap(c => c.items).find(i => i.id === pickerItem?.id);
          return found
            ? {
                ...found,
                comboComponents: (found.comboComponents ?? []).map((c) => ({
                  componentItemId: c.componentItemId,
                  name: c.componentItem.name,
                })),
              }
            : null;
        })()}
        pauseLabel={pickerItem ? pauseLabels.get(pickerItem.id) : undefined}
        formatPrice={formatPrice}
        open={!!pickerItem}
        onOpenChange={(open) => !open && setPickerItem(null)}
        onConfirm={(ids, label, _portion, weightGrams, _diner, weighing, comboSelections) => {
          if (!pickerItem) return;
          const extra = ids.reduce((sum, id) => {
            const m = pickerItem.modifierGroups.flatMap((g) => g.modifierGroup.modifiers).find((x) => x.id === id);
            return sum + (m ? Number(m.priceAdjustment) : 0);
          }, 0);
          addLine(pickerItem, ids, label, extra, weightGrams, weighing, comboSelections);
        }}
      />

      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-16 z-30 mx-auto max-w-md border-t border-[#F1E6DA] bg-white px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)]">
          {data?.payments?.online && (
            <fieldset className="mb-2 flex gap-2" aria-label={t("order.howPay")}>
              {([["CASH", "order.payCounter"], ["ONLINE", "order.payPhone"]] as const).map(([v, label]) => (
                <label key={v} className={`flex-1 cursor-pointer rounded-xl border px-3 py-1.5 text-center text-xs ${payChoice === v ? "border-[#F97316] bg-[#FFF0E3] font-semibold text-[#2B1810]" : "border-[#EDE0D4]"}`}>
                  <input type="radio" name="pay" className="sr-only" checked={payChoice === v} onChange={() => setPayChoice(v)} />
                  {t(label)}
                </label>
              ))}
            </fieldset>
          )}
          <div className="mb-2"><AllergenSummary compact information={combineAllergenSummaries(cart.flatMap(line => {
            const item = data?.categories.flatMap(c => c.items).find(i => i.id === line.menuItemId);
            return [item?.allergenInformation, ...line.modifierIds.map(id => item?.modifierGroups.flatMap(g => g.modifierGroup.modifiers).find(m => m.id === id)?.allergenInformation)];
          }))} /></div>
          {blockedByPause && <p role="status" className="mb-2 text-center text-xs text-warning">{t("menu.removePaused")}</p>}
          {serviceCharge > 0 && (
            <div className="mb-1.5 flex items-center justify-between text-xs text-[#7A6355]">
              <span>{t("order.serviceCharge")}</span>
              <span className="tabular-nums">{formatPrice(serviceCharge)}</span>
            </div>
          )}
          <button
            type="button"
            disabled={blockedByPause || placeOrder.isPending}
            onClick={handleCheckoutClick}
            className="flex h-11 w-full items-center justify-center rounded-full bg-[#F97316] px-4 text-sm font-bold text-white shadow-sm hover:bg-[#EA650C] disabled:opacity-50"
          >
            {placeOrder.isPending
              ? t("order.placingOrder")
              : `${t("order.placeOrder")} — ${cartCount} ${cartCount > 1 ? t("order.items") : t("order.item")} · ${formatPrice(cartTotal + serviceCharge)}`}
          </button>
          {placeOrder.isError && !(placeOrder.error instanceof ApiError && placeOrder.error.pausedItems.length && blockedByPause) && (
            <p role="alert" className="mt-1.5 text-center text-xs text-destructive">
              {placeOrder.error instanceof ApiError
                ? t(placeOrder.error.message)
                : t("order.couldNotPlace")}
            </p>
          )}
        </div>
      )}

      {/* Checkout Guest Details Dialog (Name + Phone) */}
      <Dialog open={checkoutOpen} onOpenChange={setCheckoutOpen}>
        <DialogContent className="max-w-sm bg-[#FDF9F4] text-[#2B1810]">
          <DialogHeader>
            <DialogTitle className="text-[#2B1810]">Your Details</DialogTitle>
            <DialogDescription className="text-[#7A6355]">
              Enter your name and phone number to send your order to the kitchen.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmedName = nameDraft.trim();
              const trimmedPhone = phoneDraft.trim();
              if (!trimmedName || trimmedPhone.length < 6) return;
              try {
                sessionStorage.setItem(nameStorageKey, trimmedName);
              } catch { /* ignore */ }
              setGuestName(trimmedName);
              setGuestPhone(trimmedPhone);
              placeOrder.mutate({
                items,
                payment: payChoice,
                guestName: trimmedName,
                guestPhone: trimmedPhone,
              });
            }}
          >
            <div>
              <Label htmlFor="checkout-name" className="text-[#2B1810]">Name</Label>
              <Input
                id="checkout-name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="Your name"
                required
                maxLength={60}
                className="mt-1 border-[#EDE0D4] bg-white text-[#2B1810]"
              />
            </div>
            <div>
              <Label htmlFor="checkout-phone" className="text-[#2B1810]">Phone Number</Label>
              <Input
                id="checkout-phone"
                type="tel"
                inputMode="tel"
                value={phoneDraft}
                onChange={(e) => setPhoneDraft(e.target.value)}
                placeholder="9876543210"
                required
                minLength={6}
                maxLength={20}
                className="mt-1 border-[#EDE0D4] bg-white text-[#2B1810]"
              />
            </div>
            <button
              type="submit"
              disabled={placeOrder.isPending || !nameDraft.trim() || phoneDraft.trim().length < 6}
              className="mt-2 h-11 w-full rounded-full bg-[#F97316] text-sm font-bold text-white shadow-sm hover:bg-[#EA650C] disabled:opacity-50"
            >
              {placeOrder.isPending ? t("order.placingOrder") : "Confirm & Place Order"}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Order Sent Confirmation Popup */}
      <Dialog open={!!orderSentPopup} onOpenChange={(open) => !open && setOrderSentPopup(null)}>
        <DialogContent className="max-w-xs bg-[#FDF9F4] text-center text-[#2B1810]">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <DialogHeader>
            <DialogTitle className="text-center text-[#2B1810]">Order Sent!</DialogTitle>
            <DialogDescription className="text-center text-[#7A6355]">
              Your order ({orderSentPopup?.orderNumber}) has been sent to the restaurant. Track live kitchen updates below.
            </DialogDescription>
          </DialogHeader>
          <button
            type="button"
            onClick={() => setOrderSentPopup(null)}
            className="h-11 w-full rounded-full bg-[#F97316] text-sm font-bold text-white"
          >
            View Order Status
          </button>
        </DialogContent>
      </Dialog>

      {/* Automatic Review Popup after Payment */}
      <Dialog open={reviewPopupOpen} onOpenChange={setReviewPopupOpen}>
        <DialogContent className="max-w-sm bg-[#FDF9F4] text-[#2B1810]">
          <DialogHeader>
            <DialogTitle className="text-[#2B1810]">Payment Successful — Leave a Review</DialogTitle>
            <DialogDescription className="text-[#7A6355]">
              Thank you for dining with us! Share your rating and an optional comment.
            </DialogDescription>
          </DialogHeader>
          {status?.order && (
            <div className="rounded-2xl border border-[#F1E6DA] bg-white p-3">
              <RatingCard orderId={status.order.id} />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Bottom Navigation Bar */}
      <nav className="fixed inset-x-0 bottom-0 z-40 mx-auto flex h-16 max-w-md items-center justify-around border-t border-[#F1E6DA] bg-white px-2">
        {[
          { id: "menu" as const, label: "Menu", Icon: Home },
          { id: "wifi" as const, label: "Wi-Fi", Icon: Wifi },
          { id: "call" as const, label: "Call", Icon: PhoneCall },
          { id: "feedback" as const, label: "Feedback", Icon: MessageSquare },
          { id: "order" as const, label: "Order", Icon: Receipt },
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-semibold transition-colors ${
                active ? "text-[#F97316]" : "text-[#7A6355]"
              }`}
            >
              <tab.Icon className="h-5 w-5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
      </div>
    </div>
  );
}
