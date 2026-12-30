package expo.modules.courtsideclipplayer

import android.content.Context
import android.net.Uri
import android.view.Gravity
import android.widget.VideoView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class CourtsideClipPlayerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CourtsideClipPlayer")
    View(CourtsideClipPlayerView::class) {
      Events("onPlaybackError", "onPlaybackEnd", "onPlaybackProgress")
      Prop("url") { view: CourtsideClipPlayerView, value: String -> view.load(value) }
      Prop("playing") { view: CourtsideClipPlayerView, value: Boolean -> view.playing = value }
      Prop("seek") { view: CourtsideClipPlayerView, value: Map<String, Double> -> view.seek((value["positionMs"] ?: 0.0).toInt()) }
    }
  }
}

class CourtsideClipPlayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val video = VideoView(context)
  private val onPlaybackError by EventDispatcher()
  private val onPlaybackEnd by EventDispatcher()
  private val onPlaybackProgress by EventDispatcher()
  private var videoWidth = 0
  private var videoHeight = 0
  private var lastPosition = -1
  private val progress = object : Runnable {
    override fun run() {
      val position = video.currentPosition
      if (videoWidth > 0 && position != lastPosition) {
        lastPosition = position
        onPlaybackProgress(mapOf("positionMs" to position, "width" to videoWidth, "height" to videoHeight))
      }
      postDelayed(this, 50)
    }
  }

  var playing = false
    set(value) {
      field = value
      if (value) video.start() else video.pause()
    }

  init {
    gravity = Gravity.CENTER
    addView(video, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    video.setOnErrorListener { _, _, _ ->
      onPlaybackError(emptyMap())
      true
    }
    video.setOnPreparedListener { player ->
      videoWidth = player.videoWidth
      videoHeight = player.videoHeight
      lastPosition = -1
    }
    video.setOnCompletionListener {
      video.seekTo(0)
      onPlaybackEnd(emptyMap())
    }
  }

  fun load(value: String) {
    val uri = Uri.parse(value)
    if (uri.scheme != "https") {
      onPlaybackError(emptyMap())
      return
    }
    video.setVideoURI(uri)
  }

  fun seek(ms: Int) = video.seekTo(ms)

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    post(progress)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(progress)
    video.stopPlayback()
    super.onDetachedFromWindow()
  }
}
