import axios from "axios";
import { refreshCsrfToken } from "../hooks/useCsrfToken";
import { apiErrorMessage } from "../utils/apiErrorMessage";

export const login = (email, password) => async (dispatch) => {
  try {
    dispatch({
      type: "LoginUserRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.post(`/api/v1/login`, { email, password }, config);

    dispatch({
      type: "LoginUserSuccess",
      payload: data.user,
    });

    // Login rotates the session (new JWT cookie) → the CSRF token bound to
    // the previous session is now stale. Fetch a fresh one so the next
    // mutating request isn't 403'd.
    await refreshCsrfToken();
  } catch (error) {
    dispatch({
      type: "LoginUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const register = (userData) => async (dispatch) => {
  try {
    dispatch({
      type: "RegisterUserRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.post(`/api/v1/register`, userData, config);

    dispatch({
      type: "RegisterUserSuccess",
      payload: data.user,
    });

    // Register creates a session → refresh CSRF token bound to it.
    await refreshCsrfToken();
  } catch (error) {
    dispatch({
      type: "RegisterUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const loadUser = () => async (dispatch) => {
  try {
    dispatch({
      type: "LoadUserRequest",
    });

    const { data } = await axios.get(`/api/v1/me`);

    dispatch({
      type: "LoadUserSuccess",
      payload: data.user,
    });
  } catch (error) {
    dispatch({
      type: "LoadUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const logoutUser = () => async (dispatch) => {
  try {
    await axios.get(`/api/v1/logout`);

    // Wipe cart items and shipping PII from all storage on logout.
    // This must happen before dispatching LogoutUserSuccess so that
    // any component re-renders triggered by the logout see an empty cart.
    dispatch({ type: "ClearCart" });

    dispatch({
      type: "LogoutUserSuccess",
    });

    // Logout clears the session → previous CSRF token is stale. Refresh so
    // subsequent mutations (e.g. re-login flows) carry a valid token.
    await refreshCsrfToken();
  } catch (error) {
    dispatch({
      type: "LogoutUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const updateUserProfile = (userData) => async (dispatch) => {
  try {
    dispatch({
      type: "UpdateProfileRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.put(`/api/v1/me/update`, userData, config);

    dispatch({
      type: "UpdateProfileSuccess",
      payload: data.success,
    });
  } catch (error) {
    dispatch({
      type: "UpdateProfileFailure",
      payload: apiErrorMessage(error),
    });
  }
};

//Update user password
export const updateUserPassword = (password) => async (dispatch) => {
  try {
    dispatch({
      type: "UpdatePasswordRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.put(`/api/v1/password/update`, password, config);

    dispatch({
      type: "UpdatePasswordSuccess",
      payload: data.success,
    });
  } catch (error) {
    dispatch({
      type: "UpdatePasswordFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const forgotUserPassword = (email) => async (dispatch) => {
  try {
    dispatch({
      type: "ForgotPasswordRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.post(`/api/v1/password/forgot`, email, config);

    dispatch({
      type: "ForgotPasswordSuccess",
      payload: data.message,
    });
  } catch (error) {
    dispatch({
      type: "ForgotPasswordFailure",
      payload: apiErrorMessage(error),
    });
  }
};

export const resetUserPassword = (token, password) => async (dispatch) => {
  try {
    dispatch({
      type: "ResetPasswordRequest",
    });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.put(`/api/v1/password/reset/${token}`, password, config);

    dispatch({
      type: "ResetPasswordSuccess",
      payload: data.success,
    });
  } catch (error) {
    dispatch({
      type: "ResetPasswordFailure",
      payload: apiErrorMessage(error),
    });
  }
};

// get All Users -- ADMIN ONLY
export const getAllUsers = () => async (dispatch) => {
  try {
    dispatch({ type: "AllUsersRequest" });
    const { data } = await axios.get(`/api/v1/admin/users`, { params: { limit: 100 } });

    dispatch({ type: "AllUsersSuccess", payload: data });
  } catch (error) {
    dispatch({ type: "AllUsersFailure", payload: apiErrorMessage(error) });
  }
};

// get  User Details -- ADMIN ONLY
export const getUserDetails = (id) => async (dispatch) => {
  try {
    dispatch({ type: "UserDetailRequest" });
    const { data } = await axios.get(`/api/v1/admin/user/${id}`);

    dispatch({ type: "UserDetailSuccess", payload: data.user });
  } catch (error) {
    dispatch({
      type: "UserDetailFailure",
      payload: apiErrorMessage(error),
    });
  }
};

// Update User -- ADMIN ONLY
export const updateUser = (id, userData) => async (dispatch) => {
  try {
    dispatch({ type: "UpdateUserRequest" });

    const config = { headers: { "Content-Type": "application/json" } };

    const { data } = await axios.put(`/api/v1/admin/user/${id}`, userData, config);

    dispatch({ type: "UpdateUserSuccess", payload: data.success });
  } catch (error) {
    dispatch({
      type: "UpdateUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

// Delete User -- ADMIN ONLY
export const deleteUser = (id) => async (dispatch) => {
  try {
    dispatch({ type: "DeleteUserRequest" });

    const { data } = await axios.delete(`/api/v1/admin/user/${id}`);

    dispatch({ type: "DeleteUserSuccess", payload: data });
  } catch (error) {
    dispatch({
      type: "DeleteUserFailure",
      payload: apiErrorMessage(error),
    });
  }
};

// Clearing Errors
export const clearErrors = () => async (dispatch) => {
  dispatch({
    type: "ClearErrors",
  });
};
