/**
 * The one delivery distance the whole app uses: the customer's delivery fee, the rider's
 * earning and the distance the customer sees on restaurant cards, the restaurant page,
 * search and the cart all come from here, so they always show the same number.
 *
 * It is the straight-line (Haversine) distance times a road factor, so it needs no
 * network call and never fails while the coordinates are known.
 */
export const DELIVERY_DISTANCE_FACTOR = 1.3;

/** Coordinates are GeoJSON order: [lng, lat]. Returns km, or null if either is unusable. */
export function deliveryDistanceKm(restaurantCoords, deliveryCoords) {
  if (!Array.isArray(restaurantCoords) || restaurantCoords.length !== 2) return null;
  if (!Array.isArray(deliveryCoords) || deliveryCoords.length !== 2) return null;
  const [rLng, rLat] = restaurantCoords.map(Number);
  const [dLng, dLat] = deliveryCoords.map(Number);
  if (![rLng, rLat, dLng, dLat].every(Number.isFinite)) return null;
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLatR = toRad(dLat - rLat);
  const dLonR = toRad(dLng - rLng);
  const a =
    Math.sin(dLatR / 2) ** 2 +
    Math.cos(toRad(rLat)) * Math.cos(toRad(dLat)) * Math.sin(dLonR / 2) ** 2;
  const straightKm = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return straightKm * DELIVERY_DISTANCE_FACTOR;
}

/** "850 m" under 1 km, "3.6 km" from 1 km up. */
export function formatDeliveryDistance(km) {
  if (!Number.isFinite(km)) return null;
  return km >= 1 ? `${km.toFixed(1)} km` : `${Math.round(km * 1000)} m`;
}

/**
 * Same shape as googleMaps.service getDrivingDistances (Map of id -> { distanceText,
 * distanceValue in metres }), but from deliveryDistanceKm, so listings show the distance
 * the bill is charged on.
 *
 * @param {{lat:number,lng:number}} origin  the customer's location
 * @param {Array<{id:any,lat:number,lng:number}>} destinations  restaurants
 */
export function getDeliveryDistances(origin, destinations) {
  const result = new Map();
  const lat = Number(origin?.lat);
  const lng = Number(origin?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return result;
  for (const dest of destinations || []) {
    const km = deliveryDistanceKm([Number(dest?.lng), Number(dest?.lat)], [lng, lat]);
    if (km == null) continue;
    result.set(String(dest.id), {
      distanceText: formatDeliveryDistance(km),
      distanceValue: Math.round(km * 1000),
      distanceKm: Math.round(km * 100) / 100,
      source: 'delivery',
    });
  }
  return result;
}
