use fitmentor_api::dynamo::DynamoStore;
use fitmentor_api::dynamo_user;

#[tokio::test]
#[ignore = "requires the staged AWS table and credentials"]
async fn copied_neon_rows_are_readable_by_rust_store() {
    let table = std::env::var("FITMENTOR_DYNAMO_TABLE").expect("FITMENTOR_DYNAMO_TABLE");
    let config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
    let store = DynamoStore::new(aws_sdk_dynamodb::Client::new(&config), table);
    let users = store.list("users").await.expect("users query");
    let plans = store.list("meal_plans").await.expect("meal plans query");
    assert_eq!(users.len(), 4);
    assert_eq!(plans.len(), 7);
    assert!(users.iter().all(|row| row.payload.get("id").is_some()));
    for row in users {
        let subject = row.payload["cf_access_sub"].as_str().expect("subject");
        let (user, _) = dynamo_user::find_user(&store, subject)
            .await
            .expect("lookup")
            .expect("account");
        assert_eq!(user.id, row.payload["id"].as_str().expect("id"));
        assert!(dynamo_user::find_profile(&store, &user.id)
            .await
            .expect("profile query")
            .is_some());
    }
}
