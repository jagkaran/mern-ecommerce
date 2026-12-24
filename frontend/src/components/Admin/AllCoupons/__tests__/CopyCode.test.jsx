import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { configureStore } from "@reduxjs/toolkit";
import { couponReducer } from "../../../../reducers/couponReducer";
import AllCouponsList from "../AllCouponsList";

const success = [];
const error = [];

vi.mock("../../../../hooks/useToast", () => ({
  useToast: () => ({
    success: (m) => success.push(m),
    error: (m) => error.push(m),
  }),
}));

const store = configureStore({ reducer: { coupon: couponReducer } });

function renderCoupons() {
  return render(
    <MemoryRouter initialEntries={["/admin/coupons"]}>
      <Routes>
        <Route
          path="*"
          element={
            <Provider store={store}>
              <AllCouponsList coupons={coupons} />
            </Provider>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

const coupons = [
  {
    _id: "c1",
    code: "SAVE20",
    name: "Summer 20",
    discountType: "percentage",
    discountValue: 20,
    usedCount: 3,
    usageLimit: 100,
    active: true,
  },
  {
    _id: "c2",
    code: "",
    name: "Blank",
    discountType: "flat",
    discountValue: 5,
    usedCount: 0,
    usageLimit: null,
    active: true,
  },
];

function setClipboard(writeText) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: writeText || vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
}

beforeEach(() => {
  success.length = 0;
  error.length = 0;
  setClipboard();
});

describe("AllCouponsList copy button", () => {
  it("renders one copy icon per coupon code in the leftmost column", () => {
    renderCoupons();
    expect(screen.getAllByRole("button", { name: "Copy coupon code" })).toHaveLength(2);
  });

  it("copies the clicked row's code and shows a success toast", async () => {
    renderCoupons();
    const [firstCopy] = screen.getAllByRole("button", { name: "Copy coupon code" });
    fireEvent.click(firstCopy);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("SAVE20");
    await waitFor(() => expect(success).toContain("Coupon code copied"));
  });

  it("does not touch the clipboard for an empty code", () => {
    renderCoupons();
    const [, secondCopy] = screen.getAllByRole("button", { name: "Copy coupon code" });
    fireEvent.click(secondCopy);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(error).toContain("Copy unavailable");
  });

  it("shows an error toast and does not crash when the clipboard rejects", async () => {
    setClipboard(vi.fn().mockRejectedValue(new Error("blocked")));
    renderCoupons();
    const [firstCopy] = screen.getAllByRole("button", { name: "Copy coupon code" });
    fireEvent.click(firstCopy);
    await waitFor(() => expect(error).toContain("Failed to copy code"));
  });

  it("keeps the toggle/delete actions intact", () => {
    renderCoupons();
    expect(screen.getAllByText("Pause")).toHaveLength(2);
    expect(screen.getAllByText("✕")).toHaveLength(2);
  });
});
