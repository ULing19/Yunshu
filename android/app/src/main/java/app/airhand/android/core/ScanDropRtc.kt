package app.airhand.android.core

import android.content.Context
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap

/** WebRTC ordered data channels for ScanDrop. ICE config intentionally contains STUN only. */
internal class ScanDropRtc(
    context: Context,
    private val sendSignal: (JSONObject) -> Unit,
    private val onMessage: (peerId: String, binary: Boolean, bytes: ByteArray) -> Unit,
    private val onState: (peerId: String, connected: Boolean) -> Unit,
) {
    private data class Link(
        val peerId: String,
        val sid: String,
        var pc: PeerConnection? = null,
        var dc: DataChannel? = null,
        var remoteDescriptionSet: Boolean = false,
        var signalReady: Boolean = false,
        val pendingIce: MutableList<IceCandidate?> = mutableListOf(),
        val pendingLocalIce: MutableList<IceCandidate> = mutableListOf(),
    )

    private val links = ConcurrentHashMap<String, Link>()
    private val factory = factory(context.applicationContext)

    fun peerJoined(peerId: String, selfId: String) {
        if (peerId.isBlank() || selfId.isBlank() || links.containsKey(peerId)) return
        // Match the desktop bridge's deterministic offerer rule.
        if (selfId < peerId) startOffer(peerId, silent = false)
    }

    fun handleSignal(msg: JSONObject, selfId: String) {
        val from = msg.optString("from")
        val sid = msg.optString("sid")
        if (from.isBlank() || sid.isBlank() || from == selfId) return
        when (msg.optString("type")) {
            "rtc-offer" -> {
                val sdp = msg.optJSONObject("sdp")?.optString("sdp")?.takeIf { it.isNotBlank() } ?: return
                closeLink(from, notify = false)
                val link = createLink(from, sid) ?: return
                link.signalReady = true
                link.pc?.setRemoteDescription(observer(link, onSet = {
                    link.remoteDescriptionSet = true
                    drainIce(link)
                    link.pc?.createAnswer(observer(link, onCreate = { answer ->
                        link.pc?.setLocalDescription(observer(link, onSet = {
                            sendSignal(JSONObject().put("type", "rtc-answer").put("to", from).put("sid", sid)
                                .put("sdp", JSONObject().put("type", "answer").put("sdp", answer.description)))
                        }), answer)
                    }), MediaConstraintsFactory.create())
                }), SessionDescription(SessionDescription.Type.OFFER, sdp))
            }
            "rtc-answer" -> {
                val link = links[from]?.takeIf { it.sid == sid } ?: return
                val sdp = msg.optJSONObject("sdp")?.optString("sdp")?.takeIf { it.isNotBlank() } ?: return
                link.pc?.setRemoteDescription(observer(link, onSet = {
                    link.remoteDescriptionSet = true
                    drainIce(link)
                }), SessionDescription(SessionDescription.Type.ANSWER, sdp))
            }
            "rtc-ice" -> {
                val link = links[from]?.takeIf { it.sid == sid } ?: return
                val candidateJson = msg.optJSONObject("candidate")
                val candidate = candidateJson?.let {
                    val mid = it.optString("sdpMid").takeIf(String::isNotBlank)
                    val line = it.optInt("sdpMLineIndex", 0)
                    val value = it.optString("candidate").takeIf(String::isNotBlank) ?: return
                    IceCandidate(mid, line, value)
                }
                if (!link.remoteDescriptionSet) link.pendingIce += candidate
                else link.pc?.addIceCandidate(candidate)
            }
            "rtc-bye" -> if (links[from]?.sid == sid) closeLink(from, notify = false)
            "rtc-reprobe" -> {
                if (selfId < from && links[from]?.dc?.state() != DataChannel.State.OPEN) {
                    closeLink(from, notify = false)
                    startOffer(from, msg.optBoolean("silent", false))
                }
            }
        }
    }

    fun sendText(peerId: String, text: String): Boolean = send(peerId, text.toByteArray(Charsets.UTF_8), binary = false)
    fun sendBinary(peerId: String, bytes: ByteArray): Boolean = send(peerId, bytes, binary = true)
    fun isOpen(peerId: String): Boolean = links[peerId]?.dc?.state() == DataChannel.State.OPEN

    fun closeAll() {
        links.keys.toList().forEach { closeLink(it, notify = false) }
    }

    fun closePeer(peerId: String) = closeLink(peerId, notify = false)

    private fun send(peerId: String, bytes: ByteArray, binary: Boolean): Boolean {
        val dc = links[peerId]?.dc?.takeIf { it.state() == DataChannel.State.OPEN } ?: return false
        return runCatching { dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), binary)) }.getOrDefault(false)
    }

    private fun startOffer(peerId: String, silent: Boolean) {
        val sid = java.util.UUID.randomUUID().toString().replace("-", "").take(12)
        val link = createLink(peerId, sid) ?: return
        val init = DataChannel.Init().apply { ordered = true }
        attachChannel(link, link.pc?.createDataChannel("scandrop", init) ?: return)
        link.pc?.createOffer(observer(link, onCreate = { offer ->
            link.pc?.setLocalDescription(observer(link, onSet = {
                sendSignal(JSONObject().put("type", "rtc-offer").put("to", peerId).put("sid", sid)
                    .put("silent", silent).put("sdp", JSONObject().put("type", "offer").put("sdp", offer.description)))
                link.signalReady = true
                link.pendingLocalIce.toList().forEach { sendCandidate(link, it) }
                link.pendingLocalIce.clear()
            }), offer)
        }), MediaConstraintsFactory.create())
    }

    private fun createLink(peerId: String, sid: String): Link? {
        val link = Link(peerId, sid)
        val ice = listOf(
            "stun:stun.hitv.com:3478", "stun:stun.miwifi.com:3478",
            "stun:stun.douyucdn.cn:18000", "stun:stun.cloudflare.com:3478",
        ).map { PeerConnection.IceServer.builder(it).createIceServer() }
        val config = PeerConnection.RTCConfiguration(ice).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        val observer = object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                if (state == PeerConnection.IceConnectionState.FAILED || state == PeerConnection.IceConnectionState.CLOSED) closeLink(peerId, notify = true)
            }
            override fun onStandardizedIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) = Unit
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
            override fun onIceCandidate(candidate: IceCandidate) {
                if (!link.signalReady) link.pendingLocalIce += candidate else sendCandidate(link, candidate)
            }
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) = Unit
            override fun onAddStream(stream: MediaStream) = Unit
            override fun onRemoveStream(stream: MediaStream) = Unit
            override fun onDataChannel(channel: DataChannel) { attachChannel(link, channel) }
            override fun onRenegotiationNeeded() = Unit
            override fun onAddTrack(receiver: RtpReceiver, streams: Array<MediaStream>) = Unit
        }
        link.pc = factory.createPeerConnection(config, observer) ?: return null
        links[peerId] = link
        return link
    }

    private fun attachChannel(link: Link, channel: DataChannel) {
        if (links[link.peerId] !== link) { channel.close(); return }
        link.dc?.unregisterObserver()
        link.dc = channel
        channel.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) = Unit
            override fun onStateChange() {
                val connected = channel.state() == DataChannel.State.OPEN
                onState(link.peerId, connected)
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                val copy = ByteArray(buffer.data.remaining())
                buffer.data.get(copy)
                onMessage(link.peerId, buffer.binary, copy)
            }
        })
    }

    private fun closeLink(peerId: String, notify: Boolean) {
        val link = links.remove(peerId) ?: return
        link.dc?.unregisterObserver()
        link.dc?.close()
        link.pc?.close()
        link.pc?.dispose()
        onState(peerId, false)
        if (notify) sendSignal(JSONObject().put("type", "rtc-bye").put("to", peerId).put("sid", link.sid))
    }

    private fun drainIce(link: Link) {
        val pending = link.pendingIce.toList()
        link.pendingIce.clear()
        pending.forEach { link.pc?.addIceCandidate(it) }
    }

    private fun sendCandidate(link: Link, candidate: IceCandidate) {
        sendSignal(JSONObject().put("type", "rtc-ice").put("to", link.peerId).put("sid", link.sid)
            .put("candidate", JSONObject().put("sdpMid", candidate.sdpMid).put("sdpMLineIndex", candidate.sdpMLineIndex).put("candidate", candidate.sdp)))
    }

    private fun observer(
        link: Link,
        onCreate: (SessionDescription) -> Unit = {},
        onSet: () -> Unit = {},
    ): SdpObserver = object : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) {
            if (links[link.peerId] === link) onCreate(description)
        }
        override fun onSetSuccess() {
            if (links[link.peerId] === link) onSet()
        }
        override fun onCreateFailure(error: String) { if (links[link.peerId] === link) closeLink(link.peerId, notify = false) }
        override fun onSetFailure(error: String) { if (links[link.peerId] === link) closeLink(link.peerId, notify = false) }
    }

    companion object {
        @Volatile private var sharedFactory: PeerConnectionFactory? = null
        private fun factory(context: Context): PeerConnectionFactory = synchronized(this) {
            sharedFactory ?: run {
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
                PeerConnectionFactory.builder().createPeerConnectionFactory().also { sharedFactory = it }
            }
        }
    }
}

private object MediaConstraintsFactory {
    fun create() = org.webrtc.MediaConstraints()
}
