import { useEffect, useMemo, useState } from "react"
import { Search, Users, Share2, Award, Loader2, ChevronRight, X } from "lucide-react"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

const INR = "₹"
const rupees = (n) =>
  `${INR}${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pts = (n) => Number(n || 0).toLocaleString("en-IN")

function Stat({ icon: Icon, label, value, helper }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2 text-slate-500">
        <Icon className="h-4 w-4" />
        <p className="text-[11px] font-bold uppercase tracking-wider">{label}</p>
      </div>
      <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
      {helper ? <p className="mt-0.5 text-xs text-slate-500">{helper}</p> : null}
    </div>
  )
}

const LEVEL_STYLES = [
  "bg-slate-900 text-white",
  "bg-emerald-100 text-emerald-800",
  "bg-sky-100 text-sky-800",
  "bg-violet-100 text-violet-800",
]

function TreeNode({ node, isRoot = false, rate }) {
  return (
    <div className={isRoot ? "" : "relative ml-6 border-l-2 border-slate-200 pl-5 pt-3"}>
      {!isRoot ? <span className="absolute left-0 top-[34px] h-0.5 w-5 bg-slate-200" /> : null}
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${LEVEL_STYLES[node.level] || LEVEL_STYLES[3]}`}>
              {isRoot ? "Referrer" : `Level ${node.level}`}
            </span>
            <div>
              <p className="font-semibold text-slate-900">{node.name}</p>
              <p className="text-xs text-slate-500">{node.phone || "-"}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-right text-xs sm:grid-cols-4">
            <div>
              <p className="text-slate-400">Delivered orders</p>
              <p className="font-semibold text-slate-800">{node.deliveredOrders}</p>
            </div>
            <div>
              <p className="text-slate-400">Own points</p>
              <p className="font-semibold text-slate-800">{pts(node.ownPoints)}</p>
            </div>
            {node.level === 1 ? (
              <div>
                <p className="text-slate-400">Earned for referrer</p>
                <p className="font-semibold text-emerald-700">
                  {pts(node.earnedForRoot)} pts <span className="text-slate-400">({rupees(node.earnedForRootValue)})</span>
                </p>
              </div>
            ) : (
              <div />
            )}
            <div>
              <p className="text-slate-400">Own referral earnings</p>
              <p className="font-semibold text-slate-800">
                {pts(node.networkEarned)} pts <span className="text-slate-400">({rupees(node.networkEarnedValue)})</span>
              </p>
            </div>
          </div>
        </div>
      </div>
      {node.children?.map((c) => (
        <TreeNode key={c.userId} node={c} rate={rate} />
      ))}
    </div>
  )
}

function TreePanel({ userId, onClose }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        const res = await adminAPI.getReferralTree(userId)
        if (!cancelled) setData(res?.data?.data || null)
      } catch (e) {
        if (!cancelled) toast.error("Failed to load referral tree")
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [userId])

  const t = data?.totals

  return (
    <div className="fixed inset-0 z-[100] flex justify-end bg-black/40" onClick={onClose}>
      <div
        className="h-full w-full max-w-3xl overflow-y-auto bg-slate-50 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Referral tree</h2>
            <p className="text-sm text-slate-500">Who referred whom, and what each person earned</p>
          </div>
          <button onClick={onClose} className="rounded-full p-2 text-slate-500 hover:bg-slate-200">
            <X className="h-5 w-5" />
          </button>
        </div>

        {loading || !data ? (
          <div className="flex justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-orange-600" />
          </div>
        ) : (
          <>
            {data.root.referredBy ? (
              <p className="mb-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">
                <b>{data.root.name}</b> was referred by <b>{data.root.referredBy.name}</b> ({data.root.referredBy.phone})
              </p>
            ) : null}

            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat icon={Users} label="Referred" value={t.levelCounts[0]} helper={`${t.networkSize} in the whole chain`} />
              <Stat icon={Share2} label="Referral earnings" value={`${pts(t.referralPoints)} pts`} helper={rupees(t.referralValue)} />
              <Stat icon={Award} label="Own order points" value={`${pts(t.ownPoints)} pts`} helper={rupees(t.ownValue)} />
              <Stat icon={Award} label="Total earned" value={`${pts(t.totalPoints)} pts`} helper={rupees(t.totalValue)} />
            </div>

            <div className="mb-4 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-800">
                Earned {pts(t.referralPoints)} pts ({rupees(t.referralValue)}) from {t.referralOrders} delivered orders of the customers referred
                directly, at {t.levelPoints[0]} pts per order.
              </p>
            </div>

            <TreeNode node={data.root} isRoot rate={t.pointsPerRupee} />
            {data.root.children.length === 0 ? (
              <p className="mt-4 text-center text-sm text-slate-500">This customer has not referred anyone yet.</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

export default function ReferralNetwork() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState(null)

  useEffect(() => {
    ;(async () => {
      try {
        setLoading(true)
        const res = await adminAPI.getReferralNetwork({})
        setData(res?.data?.data || null)
      } catch (e) {
        toast.error("Failed to load referral network")
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = data?.referrers || []
    if (!q) return list
    return list.filter((r) => r.name.toLowerCase().includes(q) || String(r.phone).includes(q))
  }, [data, search])

  const s = data?.summary

  return (
    <div className="min-h-screen bg-slate-50 p-4 lg:p-6">
      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-2 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-orange-400 to-orange-600">
            <Share2 className="h-6 w-6 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">Referral Network</h1>
        </div>
        <p className="text-sm text-slate-600">
          Who referred whom and what each customer has earned: points from their own delivered orders, plus referral points every
          time a customer they referred gets an order delivered.
        </p>
      </div>

      {loading ? (
        <div className="flex justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-orange-600" />
        </div>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon={Share2} label="Referrers" value={s?.totalReferrers || 0} />
            <Stat icon={Users} label="Referred customers" value={s?.totalReferredUsers || 0} />
            <Stat
              icon={Award}
              label="Referral points paid"
              value={pts(s?.totalReferralPoints)}
              helper={`${rupees(s?.totalReferralValue)} (${s?.pointsPerRupee || 10} pts = ${INR}1)`}
            />
            <Stat
              icon={Award}
              label="Referral points per order"
              value={`${(s?.levelPoints || [0])[0]} pts`}
              helper={s?.commissionActive ? "To the direct referrer - active" : "Commission is switched off"}
            />
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-lg font-bold text-slate-900">Referrers ({rows.length})</h2>
              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name or phone"
                  className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Referred by</th>
                    <th className="px-4 py-3 text-right">Direct</th>
                    <th className="px-4 py-3 text-right">Referred (direct / chain)</th>
                    <th className="px-4 py-3 text-right">Orders by referred</th>
                    <th className="px-4 py-3 text-right">Referral earnings (pts)</th>
                    <th className="px-4 py-3 text-right">Referral value</th>
                    <th className="px-4 py-3 text-right">Own orders</th>
                    <th className="px-4 py-3 text-right">Total value</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                        No referrals yet.
                      </td>
                    </tr>
                  ) : (
                    rows.map((r) => (
                      <tr key={r.userId} className="cursor-pointer hover:bg-slate-50" onClick={() => setSelected(r.userId)}>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{r.name}</p>
                          <p className="text-xs text-slate-500">{r.phone || "-"}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-600">{r.referredBy ? r.referredBy.name : "-"}</td>
                        <td className="px-4 py-3 text-right font-medium">{r.directReferrals}</td>
                        <td className="px-4 py-3 text-right">
                          {r.directReferrals} <span className="text-slate-400">/ {r.networkSize}</span>
                        </td>
                        <td className="px-4 py-3 text-right">{r.networkOrders}</td>
                        <td className="px-4 py-3 text-right">
                          <b>{pts(r.referralPoints)}</b>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-emerald-700">{rupees(r.referralValue)}</td>
                        <td className="px-4 py-3 text-right">
                          {r.ownOrders} <span className="text-slate-400">({pts(r.ownPoints)} pts)</span>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold">{rupees(r.totalValue)}</td>
                        <td className="px-4 py-3 text-right text-slate-400">
                          <ChevronRight className="inline h-4 w-4" />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {selected ? <TreePanel userId={selected} onClose={() => setSelected(null)} /> : null}
    </div>
  )
}
