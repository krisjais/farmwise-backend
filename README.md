# farmwise-backend

## Cloudinary equipment photos

Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in the backend environment. Keep the API secret on the server and restart the API after setting these values. If they are missing, photo uploads return `503 MEDIA_UNAVAILABLE` and the remaining marketplace APIs continue to work.

Signed-in farmers and equipment owners upload a multipart image as field `file` to `POST /api/v1/media/equipment`. The endpoint accepts JPEG, PNG, and WebP files up to 8 MB, checks file signatures, and streams the image to the private `farmwise/equipment` Cloudinary folder. It returns a short-lived media ID and secure URL. Sale listing creation supplies those IDs as `mediaIds`. The backend verifies ownership and expiry, claims each photo for one listing, and saves Cloudinary URLs in the existing sale asset. Unattached uploads expire after 24 hours. `DELETE /api/v1/media/equipment/:id` removes an unattached image owned by the caller.

Install the backend dependencies with `npm install` after pulling this change.

## Demo accounts on a live domain

For a hackathon deployment that should retain its live database mode while exposing the built-in farmer and equipment-owner demo users, set `ENABLE_DEMO_LOGINS=true` on the backend. Keep `APP_MODE=live`. Build the backend and run `npm run seed:demo-merge` once with the same `MONGODB_URI` used by the API. This command merges only the named demo accounts, farms, sample plans, crop rules, and equipment; it does not clear collections or replace non-demo village records. If a demo ID conflicts with an existing non-demo record, the merge stops with an error. Elevated demo admin and reviewer accounts are omitted and blocked on live mode so public demo sessions cannot moderate real users or listings. Use the separately bootstrapped live administrator for `/admin`.

The live-mode demo sign-ins are Meera, Suresh, Kiran, and Ramesh Pawar (Bidkin equipment owner). They use `FarmWise@123`. Ramesh's Bidkin listings include a 5 HP pump, an HDPE pipe set, and a 7 HP mini tiller near the Bidkin village centroid. These are public demo credentials/listings, not live personal-account data. Redeploy/restart the backend after setting `ENABLE_DEMO_LOGINS=true`, then run `npm run seed:demo-merge` after building to merge the demo listings without clearing existing records.

## Hyperlocal rentals

The website and Expo app use the same backend. MOTI reads the same discovery results and recent bookings for the active farm. When a rental links to a season plan, the backend applies its confirmed expense once.

- Discovery starts at 10 km from the saved farmland pin and sorts by nearest first. The clients allow 15, 25, and 50 km. Search by category, availability, transport choice, and amount payable. The amount payable includes any refundable deposit.
- MongoDB uses a GeoJSON 2dsphere index for equipment locations. Older listings with a known village and no point can use an approximate village pin. The web map uses a street basemap. The Expo map shows the same equipment points with distance rings and works without map tiles.
- Set `RENTAL_OSRM_URL` in the backend process environment to a trusted OSRM deployment with local road coverage. The backend uses directional road distances and estimated driving times. When routing is unavailable, both clients label the straight-line distance and show when mileage pricing uses that estimate.

### Pricing and reservations

The owner sets a delivery radius and each leg's base fee and rate per kilometre. The hirer can choose delivery and collection, either leg on its own, or self-pickup when the owner offers it. Hire uses the number of days in the half-open rental dates. The calculation adds each selected transport leg once and includes other mandatory charges. The refundable deposit stays outside the budget expense. Older listings keep their fixed fees until an owner saves a transport policy.

Quotes freeze the terms version and the charge breakdown. A unique asset/day index and a transaction prevent two overlapping acceptances. Cancellation and return release slots in the booking transaction. Confirmation adds the expense to the selected plan or the latest plan for the same field. Starting from an equipment estimate lets the confirmed rental replace it. Where no plan exists, the budget shows the confirmed rental and attaches it when a plan is created.

### API

| Endpoint | Rental inputs |
| --- | --- |
| `GET /api/v1/assets` | `fieldId`, `category`, `radiusKm`, `startDate`, `endDate`, `maxPayablePaise`, `transportMode`, and `sortBy`. The `maxDistanceKm` parameter remains supported. |
| `POST /api/v1/assets/:id/quote` | `startDate`, `endDate`, optional `fieldId`, and optional `transportMode`. The end date is exclusive. |
| `PATCH /api/v1/assets/:id/transport` | The owner supplies `expectedTermsVersion` and `transportPolicy`. |
| Existing booking endpoints | Combine the server quote, accepted terms, and idempotency key. Booking responses include the agreed transport breakdown. |

Run `npm test` in the backend. Set `FARMWISE_TEST_MONGODB_URI` to a test replica set to include geospatial discovery, route pricing, simultaneous acceptance, and budget integration. The route-pricing test uses a local OSRM fixture with distinct delivery and collection distances.
