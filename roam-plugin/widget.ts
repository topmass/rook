export const SEND_PREFIX = "__rook_send_";

// Each call changes a single field. Pi checks the resulting state size at commit.
export const widgetHelper = `<script>
globalThis.rook = {
  send(value) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
    return pi.state.change(state => { state["${SEND_PREFIX}" + id] = value; });
  }
};
</script>`;
