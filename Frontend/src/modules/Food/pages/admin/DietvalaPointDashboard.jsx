import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Card, CardContent, CardHeader, CardTitle } from "@food/components/ui/card"
import { adminAPI } from "@food/api"

const INR = "₹"
const money = (n) => {
  const v = Number(n || 0)
  const text = Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${v < 0 ? "-" : ""}${INR}${text}`
}

const STATUS_LABEL = {
  created: "Pending",
  confirmed: "Accepted",
  preparing: "Processing",
  ready_for_pickup: "Processing",
  picked_up: "On the way",
  delivered: "Delivered",
  cancelled_by_user: "Cancelled",
  cancelled_by_restaurant: "Cancelled",
  cancelled_by_admin: "Cancelled",
  dead: "Cancelled",
}

function Stat({ label, value, helper }) {
  return (
    <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-neutral-500">{label}</p>
      <p className="mt-1 text-xl font-bold text-neutral-900">{value}</p>
      {helper ? <p className="mt-0.5 text-[11px] text-neutral-500">{helper}</p> : null}
    </div>
  )
}

function Row({ label, value, bold, negative, note }) {
  return (
    <div className={`flex items-start justify-between gap-4 py-2 text-sm ${bold ? "font-semibold text-neutral-900" : "text-neutral-700"}`}>
      <div>
        <p>{label}</p>
        {note ? <p className="text-[11px] font-normal text-neutral-500">{note}</p> : null}
      </div>
      <p className={`shrink-0 tabular-nums ${negative ? "text-rose-600" : ""}`}>{value}</p>
    </div>
  )
}

export default function DietvalaPointDashboard({ period = "overall", zoneId = "all" }) {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState("")

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        setIsLoading(true)
        setError("")
        const params = { period }
        if (zoneId && zoneId !== "all") params.zoneId = zoneId
        const res = await adminAPI.getDietvalaPointDashboard(params)
        if (!cancelled) setData(res?.data?.data || null)
      } catch (e) {
        if (!cancelled) setError("Failed to load Dietvala Point dashboard")
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [period, zoneId])

  const s = data?.summary || {}
  const c = data?.calculation || {}
  const recent = data?.recentOrders || []
  const foods = data?.foods || { items: [], totalItems: 0, totalQuantity: 0, totalAmount: 0 }

  return (
    <div className="mt-8 space-y-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold text-neutral-900">Dietvala Point Dashboard</h2>
        <p className="text-sm text-neutral-500">
          Orders paid fully with Dietvala points. These are not counted in the dashboard above. The points
          discount is paid by admin; the restaurant always receives its full amount.
        </p>
      </div>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Point orders" value={isLoading ? "..." : s.totalOrders || 0} helper={`${s.deliveredOrders || 0} delivered`} />
        <Stat label="Pending" value={isLoading ? "..." : s.pendingOrders || 0} />
        <Stat label="Cancelled" value={isLoading ? "..." : s.cancelledOrders || 0} />
        <Stat label="Points redeemed" value={isLoading ? "..." : Number(c.pointsRedeemed || 0).toLocaleString("en-IN")} helper="Delivered orders" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="border-neutral-200 bg-white">
          <CardHeader className="border-b border-neutral-200 pb-3">
            <CardTitle className="text-lg text-neutral-900">Customer bill</CardTitle>
            <p className="text-xs text-neutral-500">Delivered point orders</p>
          </CardHeader>
          <CardContent className="divide-y divide-neutral-100 pt-2">
            <Row label="Food subtotal" value={money(c.itemSubtotal)} note={`includes admin markup ${money(c.markup)}`} />
            <Row label="Tax" value={money(c.tax)} />
            <Row label="Delivery fee" value={money(c.deliveryFee)} />
            <Row label="Platform fee" value={money(c.platformFee)} />
            <Row label="Packaging fee" value={money(c.packagingFee)} />
            <Row label="Coupon discount" value={`- ${money(c.couponDiscount)}`} negative />
            <Row label="Bill before points" value={money(c.orderValueBeforePoints)} bold />
            <Row label={`Dietvala points used (${Number(c.pointsRedeemed || 0).toLocaleString("en-IN")} pts)`} value={`- ${money(c.pointsDiscount)}`} negative />
            <Row label="Customer paid" value={money(c.customerPaid)} bold />
          </CardContent>
        </Card>

        <Card className="border-neutral-200 bg-white">
          <CardHeader className="border-b border-neutral-200 pb-3">
            <CardTitle className="text-lg text-neutral-900">Who gets what</CardTitle>
            <p className="text-xs text-neutral-500">Delivered point orders</p>
          </CardHeader>
          <CardContent className="divide-y divide-neutral-100 pt-2">
            <Row label="Restaurant payout (full)" value={money(c.restaurantPayout)} note="Not reduced by points" bold />
            <Row label="Rider payout" value={money(c.riderPayout)} />
            <Row
              label="Admin margin before points"
              value={money(c.adminMarginBeforePoints)}
              note="Fees + commission + markup + taxes - rider - coupon"
            />
            <Row label="Points discount borne by admin" value={`- ${money(c.pointsDiscount)}`} negative />
            <Row
              label="Admin net after points"
              value={money(c.adminNetAfterPoints)}
              negative={Number(c.adminNetAfterPoints) < 0}
              bold
            />
          </CardContent>
        </Card>
      </div>

      <Card className="border-neutral-200 bg-white">
        <CardHeader className="flex flex-row items-center justify-between border-b border-neutral-200 pb-3">
          <CardTitle className="text-lg text-neutral-900">Recent point orders</CardTitle>
          <button
            type="button"
            onClick={() => navigate("/admin/food/orders/dietvala-point")}
            className="text-sm font-medium text-emerald-700 hover:underline"
          >
            View all
          </button>
        </CardHeader>
        <CardContent className="overflow-x-auto pt-2">
          {recent.length === 0 ? (
            <p className="py-6 text-center text-sm text-neutral-500">{isLoading ? "Loading..." : "No Dietvala point orders yet."}</p>
          ) : (
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider text-neutral-500">
                  <th className="py-2 pr-3">Order</th>
                  <th className="py-2 pr-3">Customer</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Points</th>
                  <th className="py-2 pr-3 text-right">Discount</th>
                  <th className="py-2 pr-3 text-right">Customer paid</th>
                  <th className="py-2 pr-3 text-right">Restaurant</th>
                  <th className="py-2 text-right">Admin net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {recent.map((o) => (
                  <tr key={o.id} className="text-neutral-800">
                    <td className="py-2 pr-3 font-medium">{o.orderId}</td>
                    <td className="py-2 pr-3">{o.customer || "-"}</td>
                    <td className="py-2 pr-3">{STATUS_LABEL[o.orderStatus] || o.orderStatus}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{Number(o.pointsRedeemed || 0).toLocaleString("en-IN")}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(o.pointsDiscount)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(o.customerPaid)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(o.restaurantPayout)}</td>
                    <td className={`py-2 text-right tabular-nums ${Number(o.adminNetAfterPoints) < 0 ? "text-rose-600" : ""}`}>
                      {money(o.adminNetAfterPoints)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card className="border-neutral-200 bg-white">
        <CardHeader className="border-b border-neutral-200 pb-3">
          <CardTitle className="text-lg text-neutral-900">Dietvala Food</CardTitle>
          <p className="text-xs text-neutral-500">
            Food sold through Dietvala point orders only (delivered). Not included in the main dashboard.
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Stat label="Different foods" value={isLoading ? "..." : foods.totalItems} />
            <Stat label="Total quantity" value={isLoading ? "..." : Number(foods.totalQuantity).toLocaleString("en-IN")} />
            <Stat label="Food value" value={isLoading ? "..." : money(foods.totalAmount)} />
          </div>
          <div className="overflow-x-auto">
            {foods.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-neutral-500">{isLoading ? "Loading..." : "No Dietvala food sold yet."}</p>
            ) : (
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wider text-neutral-500">
                    <th className="py-2 pr-3">Food</th>
                    <th className="py-2 pr-3">Restaurant</th>
                    <th className="py-2 pr-3 text-right">Orders</th>
                    <th className="py-2 pr-3 text-right">Quantity</th>
                    <th className="py-2 pr-3 text-right">Amount</th>
                    <th className="py-2 text-right">Last ordered</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {foods.items.map((f, i) => (
                    <tr key={`${f.itemId}-${f.variantName}-${i}`} className="text-neutral-800">
                      <td className="py-2 pr-3 font-medium">
                        <span className={`mr-2 inline-block h-2 w-2 rounded-full ${f.isVeg === false ? "bg-rose-500" : "bg-emerald-500"}`} />
                        {f.name}
                        {f.variantName ? <span className="text-neutral-500"> ({f.variantName})</span> : null}
                      </td>
                      <td className="py-2 pr-3">{f.restaurant || "-"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{f.orders}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{f.quantity}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(f.amount)}</td>
                      <td className="py-2 text-right text-neutral-600">
                        {f.lastOrderedAt ? new Date(f.lastOrderedAt).toLocaleDateString("en-IN") : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
