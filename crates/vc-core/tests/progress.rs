use vc_core::ProgressParser;

#[test]
fn parsea_tiempo_velocidad_y_fin() {
    let mut parser = ProgressParser::new(10.0);

    let progress = parser.feed("out_time=00:00:05.000000").clone();
    assert_eq!(progress.out_time_sec, Some(5.0));
    assert_eq!(progress.percent, Some(50.0));

    let progress = parser.feed("speed=2.0x").clone();
    assert_eq!(progress.speed, Some(2.0));

    let progress = parser.feed("progress=end").clone();
    assert!(progress.done);
    assert_eq!(progress.percent, Some(100.0));
}

#[test]
fn parsea_tamano_y_bitrate() {
    let mut parser = ProgressParser::new(10.0);

    let progress = parser.feed("total_size=1048576").clone();
    assert_eq!(progress.total_size, Some(1_048_576));

    let progress = parser.feed("bitrate=2500.5kbits/s").clone();
    assert_eq!(progress.bitrate_kbps, Some(2500.5));
}
