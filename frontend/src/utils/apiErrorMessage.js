/**
 * Safely extract an error message from an axios error.
 *
 * @param {object} error - Axios error (or any value)
 * @param {string} fallback - Message when no server message is available
 * @returns {string} error.response.data.message or fallback
 */
export function apiErrorMessage(error, fallback = "Something went wrong") {
  return error?.response?.data?.message || fallback;
}
