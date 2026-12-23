use fitmentor_api::dynamo::{table_partition, user_date_partition, DynamoStore};
use fitmentor_api::dynamo_user;

#[tokio::test]
#[ignore = "requires the staged AWS table and credentials"]
async fn staged_rows_are_readable_by_rust_store() {
    let table = std::env::var("FITMENTOR_DYNAMO_TABLE").expect("FITMENTOR_DYNAMO_TABLE");
    let config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
    let store = DynamoStore::new(aws_sdk_dynamodb::Client::new(&config), table);
    let users = store
        .query(&table_partition("users"))
        .await
        .expect("users query");
    assert_eq!(users.len(), 4);
    assert!(users.iter().all(|row| row.payload.get("id").is_some()));
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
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
        store
            .query(&user_date_partition("meal_plans", subject, &today))
            .await
            .expect("meal plan partition query");
    }
}
