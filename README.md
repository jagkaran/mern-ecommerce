# 🛒 MERN E-Commerce

> Full-stack e-commerce platform: MongoDB, Express, React, Node.js.
> JWT httpOnly cookie auth, Stripe PaymentIntents + HMAC-verified webhooks,
> Cloudinary storage, Jest + Playwright testing, GitHub Actions CI.

![Node Version](https://img.shields.io/badge/node-%3E=22.0.0-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

## 📦 Tech Stack

| Layer    | Technology                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------- |
| Frontend | React 18, Redux Toolkit 2, Material UI 6, Tailwind CSS v4, React Router v7, Vite 8, Lenis, motion     |
| Backend  | Node.js 22, Express 5, Mongoose 9 (CommonJS)                                                          |
| Database | MongoDB Atlas                                                                                         |
| Auth     | JWT (httpOnly + secure + sameSite=strict cookie)                                                      |
| Payments | Stripe (amount computed server-side from DB prices)                                                   |
| Storage  | Cloudinary                                                                                            |
| Testing  | Jest + Supertest + mongodb-memory-server (backend), Vitest + RTL + jsdom (frontend), Playwright (E2E) |
| CI/CD    | GitHub Actions → Render                                                                               |

## 🚀 Quick Start

```bash
# 1. Install dependencies
npm install
npm install --prefix frontend

# 2. Configure environment (placeholders — replace with real values)
cp backend/config/config.env.example backend/config/config.env
# Required: DB_URI, JWT_SECRET, STRIPE_*, CLOUDINARY_*, CSRF_SECRET

# 3. Run in development
npm run dev                # backend, PORT env or :5000
npm start --prefix frontend  # frontend on :3000 (Vite proxies /api to backend)
```

## 📂 Project Structure

```
mern-ecommerce/
├── backend/                   # Express.js backend (CJS)
│   ├── controllers/           # Business logic (catchAsyncErrors + ErrorHandler)
│   ├── services/              # order, payment, coupon, email, checkout, storage…
│   ├── models/                # Mongoose schemas
│   ├── routes/                # API endpoints
│   ├── middleware/            # auth, error handling, validation, cache
│   ├── utils/                 # JWT, email, logger, transaction, pricing, pagination
│   ├── config/                # Database configuration
│   └── __tests__/             # Jest tests (mongodb-memory-server)
├── frontend/                  # React frontend (Vite)
│   ├── src/
│   │   ├── components/        # page components in role-named subdirs (no pages/ dir)
│   │   ├── design/            # tokens + primitives (Container, Section, Grid…)
│   │   ├── hooks/             # useToast, useWishlist, useCurrency, useCsrfToken…
│   │   ├── actions/           # Redux Toolkit thunks
│   │   ├── reducers/          # Redux slices (User, Cart, Product, Order…)
│   │   ├── store/             # Redux store config
│   │   └── utils/             # apiErrorMessage, lenis, miniCart, searchOverlay…
│   ├── public/
│   └── index.html
├── docs/                      # reports + guides
├── e2e/                       # Playwright E2E tests
└── coverage/                  # Jest coverage reports
```

## 🔑 Key API Endpoints

| Method   | Endpoint                      | Description                                                 |
| -------- | ----------------------------- | ----------------------------------------------------------- |
| `POST`   | `/api/v1/register`            | User registration                                           |
| `POST`   | `/api/v1/login`               | Login (rate-limited: 20 req/15 min)                         |
| `GET`    | `/api/v1/logout`              | Logout                                                      |
| `GET`    | `/api/v1/me`                  | Current user profile                                        |
| `GET`    | `/api/v1/products`            | Product list (paginated, cached)                            |
| `GET`    | `/api/v1/products/categories` | Active categories (cached)                                  |
| `GET`    | `/api/v1/product/:id`         | Product detail (cached)                                     |
| `POST`   | `/api/v1/order/new`           | Create order (transaction, atomic stock)                    |
| `GET`    | `/api/v1/order/:id`           | Order detail                                                |
| `GET`    | `/api/v1/orders/me`           | My orders (paginated)                                       |
| `GET`    | `/api/v1/admin/orders`        | All orders, admin (paginated)                               |
| `PUT`    | `/api/v1/admin/order/:id`     | Update order status, admin                                  |
| `DELETE` | `/api/v1/admin/order/:id`     | Delete order, admin                                         |
| `POST`   | `/api/v1/payment/process`     | Stripe PaymentIntent (`{ orderItems }`, amount server-side) |
| `GET`    | `/api/v1/getstripeapikey`     | Stripe publishable key                                      |
| `POST`   | `/api/v1/payment/webhook`     | Stripe webhook (signature verified)                         |

## 🛡️ Security

- JWT: httpOnly + secure + sameSite=strict cookie
- CSRF: `csrf-csrf` double-submit cookie, `X-CSRF-Token` header (required in production)
- `express-mongo-sanitize`, `express-xss-sanitizer`, Helmet, CORS origin whitelist
- Rate limiting: auth (20/15min), products (100/15min)
- Stripe webhook: raw-body HMAC verification via `STRIPE_WEBHOOK_SECRET`
- Payment amounts computed server-side; legacy `{ amount }` bodies rejected with 400
- Order creation in a transaction; stock via atomic `$inc`
- Secret scanning (gitleaks) in CI; pre-commit hooks (prettier, eslint, jest)

## 🧪 Tests

```bash
# Backend (Jest, in-memory MongoDB)
npm test
npm test -- --coverage

# Frontend (Vitest)
npm test --prefix frontend

# Frontend build smoke
npm run build --prefix frontend

# E2E (Playwright)
npm run e2e
npm run e2e:ui
```

Coverage thresholds (package.json): statements 70%, branches 45%, functions 55%, lines 70%.
Target thresholds: 80% / 70% / 75% / 80%.

## 🔧 CI (GitHub Actions)

Jobs: **lint** (eslint backend + prettier repo-wide) → **test** (backend Jest + coverage, mongodb-memory-server cache) → **audit** (`npm audit --audit-level=high`, root + frontend, blocking) → **frontend-tests** (Vitest) → **fe-build** (Vite production build) → **secret-scan** (gitleaks, fetch-depth 0).

## 🚢 Deployment (Render)

1. Connect GitHub repo as a Web Service.
2. Build: `npm install && npm install --prefix frontend && npm run build --prefix frontend`
3. Start: `node backend/server.js`
4. Set env vars in Render: `DB_URI`, `JWT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CSRF_SECRET`, `CLOUDINARY_*`, `CLIENT_URL`, `NODE_ENV=production`.

See `backend/config/config.env.example` for the full placeholder list (no real secrets).

## 📚 Documentation

- [CLAUDE.md](CLAUDE.md) — Claude Code guide for this codebase
- [docs/reports/CODEBASE_ANALYSIS_REPORT.md](docs/reports/CODEBASE_ANALYSIS_REPORT.md)
- [docs/guides/QUICK_REFERENCE.md](docs/guides/QUICK_REFERENCE.md)

## 🛠️ Audit Remediation (branch `fix/audit-remediation`, not pushed)

Batches A–G per AUDIT_REPORT/AUDIT_APPENDIX. Committed so far: B3–C4, D1–D3, E1–E3, F. Remaining: docs sync (this README + CLAUDE.md) and user-consent items (D4 dead-code deletion, B6/B7/C6). Full deliverable list in the session summary.

## 🤝 Contributing

1. Branch from `master`, small conventional commits, one item per commit.
2. Run the verification gate: prettier, eslint (`backend`), backend Jest `--coverage`, frontend Vitest, frontend build.
3. Add tests for new features; never skip or disable coverage thresholds.
4. Open a PR — do not push directly to `master`.

## 📝 License

MIT License.
